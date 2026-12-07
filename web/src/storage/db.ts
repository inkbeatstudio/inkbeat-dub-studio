// Local-first persistence in IndexedDB.
// - projects: index records {id, name, modifiedAt, rev}
// - revisions: [projectId, rev] -> {json, checksum}; save = one transaction that
//   writes a new revision and moves the pointer (atomic). Last N kept.
// - media: immutable original blobs (never rewritten; cache cleanup never
//   touches them)
// - journal: recording chunks [sessionId, seq] written while recording, so a
//   crash/tab close leaves recoverable audio.
import { Project, migrateProject, serializeProject } from '../core/model';
import { crc32 } from '../core/zip';

const DB_NAME = 'inkbeat-dub-studio';
const DB_VERSION = 1;
export const KEEP_REVISIONS = 20;

export interface ProjectIndex { id: string; name: string; modifiedAt: string; rev: number; sizeBytes: number }
export interface JournalSession { sessionId: string; projectId: string; cueId?: string; sampleRate: number; channels: number; recordStart: number; latencyMs: number; startedAt: string; input: string; finished: boolean }

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
function done(tx: IDBTransaction): Promise<void> {
  return new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error ?? new Error('Transaction aborted')); });
}

export class StorageError extends Error {}

export class Store {
  private constructor(private db: IDBDatabase) {}

  static async open(factory: IDBFactory = indexedDB, name = DB_NAME): Promise<Store> {
    const r = factory.open(name, DB_VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('revisions')) db.createObjectStore('revisions');
      if (!db.objectStoreNames.contains('media')) db.createObjectStore('media');
      if (!db.objectStoreNames.contains('journal')) db.createObjectStore('journal');
      if (!db.objectStoreNames.contains('sessions')) db.createObjectStore('sessions', { keyPath: 'sessionId' });
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    return new Store(await req(r));
  }
  close() { this.db.close(); }

  async listProjects(): Promise<ProjectIndex[]> {
    const tx = this.db.transaction('projects');
    const all = await req(tx.objectStore('projects').getAll()) as ProjectIndex[];
    return all.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  }

  /** Atomic save: new revision + pointer update in one transaction. */
  async saveProject(p: Project): Promise<number> {
    const json = serializeProject(p);
    const bytes = new TextEncoder().encode(json);
    const checksum = crc32(bytes);
    const tx = this.db.transaction(['projects', 'revisions'], 'readwrite');
    const ps = tx.objectStore('projects'), rs = tx.objectStore('revisions');
    const prev = await req(ps.get(p.id)) as ProjectIndex | undefined;
    const rev = (prev?.rev ?? 0) + 1;
    rs.put({ json, checksum, savedAt: new Date().toISOString() }, [p.id, rev]);
    ps.put({ id: p.id, name: p.name, modifiedAt: p.modifiedAt, rev, sizeBytes: bytes.length } satisfies ProjectIndex);
    if (rev > KEEP_REVISIONS) rs.delete(IDBKeyRange.bound([p.id, 0], [p.id, rev - KEEP_REVISIONS], false, false));
    await done(tx);
    return rev;
  }

  /** Load latest valid revision; falls back to older ones if corrupt. */
  async loadProject(id: string): Promise<{ project: Project; rev: number; recoveredFrom?: number }> {
    const tx = this.db.transaction(['projects', 'revisions']);
    const idx = await req(tx.objectStore('projects').get(id)) as ProjectIndex | undefined;
    if (!idx) throw new StorageError('Project not found');
    const rs = tx.objectStore('revisions');
    for (let rev = idx.rev; rev > Math.max(0, idx.rev - KEEP_REVISIONS); rev--) {
      const rec = await req(rs.get([id, rev])) as { json: string; checksum: number } | undefined;
      if (!rec) continue;
      try {
        if (crc32(new TextEncoder().encode(rec.json)) !== rec.checksum) throw new Error('checksum');
        const project = migrateProject(JSON.parse(rec.json));
        return { project, rev, recoveredFrom: rev !== idx.rev ? idx.rev : undefined };
      } catch { /* try older revision */ }
    }
    throw new StorageError('No valid revision found');
  }

  async listRevisions(id: string): Promise<{ rev: number; savedAt: string; size: number }[]> {
    const tx = this.db.transaction('revisions');
    const rs = tx.objectStore('revisions');
    const keys = await req(rs.getAllKeys(IDBKeyRange.bound([id, 0], [id, Infinity]))) as [string, number][];
    const out = [];
    for (const k of keys) { const r = await req(rs.get(k)) as any; out.push({ rev: k[1], savedAt: r.savedAt, size: r.json.length }); }
    return out.reverse();
  }

  async loadRevision(id: string, rev: number): Promise<Project> {
    const r = await req(this.db.transaction('revisions').objectStore('revisions').get([id, rev])) as any;
    if (!r) throw new StorageError('Revision not found');
    return migrateProject(JSON.parse(r.json));
  }

  async deleteProject(id: string, mediaIds: string[] = []) {
    const tx = this.db.transaction(['projects', 'revisions', 'media'], 'readwrite');
    tx.objectStore('projects').delete(id);
    tx.objectStore('revisions').delete(IDBKeyRange.bound([id, 0], [id, Infinity]));
    for (const m of mediaIds) tx.objectStore('media').delete(m);
    await done(tx);
  }

  // ---- media (immutable) ---------------------------------------------------
  async putMedia(id: string, blob: Blob): Promise<void> {
    const tx = this.db.transaction('media', 'readwrite');
    const existing = await req(tx.objectStore('media').getKey(id));
    if (existing !== undefined) { await done(tx); return; } // originals are never overwritten
    tx.objectStore('media').put(blob, id);
    await done(tx);
  }
  async getMedia(id: string): Promise<Blob | undefined> {
    return await req(this.db.transaction('media').objectStore('media').get(id)) as Blob | undefined;
  }
  /** Delete a blob (caller must ensure it is an unused processed copy, never an original). */
  async deleteMedia(id: string) { const tx = this.db.transaction('media', 'readwrite'); tx.objectStore('media').delete(id); await done(tx); }
  async listMediaKeys(): Promise<string[]> {
    return await req(this.db.transaction('media').objectStore('media').getAllKeys()) as string[];
  }

  // ---- recording journal ---------------------------------------------------
  async beginSession(s: JournalSession) {
    const tx = this.db.transaction('sessions', 'readwrite'); tx.objectStore('sessions').put(s); await done(tx);
  }
  async appendChunk(sessionId: string, seq: number, chunk: Float32Array[]) {
    const tx = this.db.transaction('journal', 'readwrite');
    tx.objectStore('journal').put(chunk.map(c => c.slice()), [sessionId, seq]);
    await done(tx);
  }
  async readSession(sessionId: string): Promise<Float32Array[]> {
    const tx = this.db.transaction(['journal', 'sessions']);
    const s = await req(tx.objectStore('sessions').get(sessionId)) as JournalSession | undefined;
    const chunks = await req(tx.objectStore('journal').getAll(IDBKeyRange.bound([sessionId, 0], [sessionId, Infinity]))) as Float32Array[][];
    const nch = s?.channels ?? chunks[0]?.length ?? 1;
    const total = chunks.reduce((a, c) => a + (c[0]?.length ?? 0), 0);
    const out = Array.from({ length: nch }, () => new Float32Array(total));
    let o = 0;
    for (const c of chunks) { for (let ch = 0; ch < nch; ch++) out[ch].set(c[ch] ?? c[0], o); o += c[0]?.length ?? 0; }
    return out;
  }
  async finishSession(sessionId: string, discard = true) {
    const tx = this.db.transaction(['journal', 'sessions'], 'readwrite');
    tx.objectStore('sessions').delete(sessionId);
    if (discard) tx.objectStore('journal').delete(IDBKeyRange.bound([sessionId, 0], [sessionId, Infinity]));
    await done(tx);
  }
  async unfinishedSessions(): Promise<JournalSession[]> {
    return await req(this.db.transaction('sessions').objectStore('sessions').getAll()) as JournalSession[];
  }

  async kvGet<T>(key: string): Promise<T | undefined> { return await req(this.db.transaction('kv').objectStore('kv').get(key)) as T | undefined; }
  async kvSet(key: string, v: unknown) { const tx = this.db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, key); await done(tx); }
}

export async function storageEstimate(): Promise<{ usage: number; quota: number; persisted: boolean } | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return null;
  const e = await navigator.storage.estimate();
  const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
  return { usage: e.usage ?? 0, quota: e.quota ?? 0, persisted };
}
