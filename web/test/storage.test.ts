import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { Store, KEEP_REVISIONS } from '../src/storage/db';
import { createProject } from '../src/core/model';
import * as E from '../src/core/edit';

const fresh = () => Store.open(new IDBFactory(), 'test');

describe('storage', () => {
  it('save/reopen roundtrip with revisions', async () => {
    const s = await fresh();
    const p = createProject('Серія 01');
    E.addCue(p, 0, 48000, { original: 'Привіт' });
    expect(await s.saveProject(p)).toBe(1);
    p.name = 'Серія 01 v2';
    expect(await s.saveProject(p)).toBe(2);
    const { project, rev } = await s.loadProject(p.id);
    expect(rev).toBe(2); expect(project.name).toBe('Серія 01 v2'); expect(project.cues[0].original).toBe('Привіт');
    expect((await s.listProjects())[0].name).toBe('Серія 01 v2');
    expect((await s.loadRevision(p.id, 1)).name).toBe('Серія 01');
  });
  it('keeps a bounded number of revisions', async () => {
    const s = await fresh();
    const p = createProject('x');
    for (let i = 0; i < KEEP_REVISIONS + 5; i++) await s.saveProject(p);
    expect((await s.listRevisions(p.id)).length).toBe(KEEP_REVISIONS);
  });
  it('falls back to previous revision when latest is corrupt', async () => {
    const f = new IDBFactory();
    const s = await Store.open(f, 'c');
    const p = createProject('ok'); await s.saveProject(p);
    p.name = 'newer'; await s.saveProject(p);
    // corrupt revision 2 directly
    const db: IDBDatabase = (s as any).db;
    await new Promise<void>((res) => { const tx = db.transaction('revisions', 'readwrite'); tx.objectStore('revisions').put({ json: '{"broken', checksum: 1 }, [p.id, 2]); tx.oncomplete = () => res(); });
    const r = await s.loadProject(p.id);
    expect(r.rev).toBe(1); expect(r.recoveredFrom).toBe(2); expect(r.project.name).toBe('ok');
  });
  it('media originals are immutable', async () => {
    const s = await fresh();
    await s.putMedia('m', new Blob(['original']));
    await s.putMedia('m', new Blob(['overwrite attempt']));
    expect(await (await s.getMedia('m'))!.text()).toBe('original');
  });
  it('recording journal survives and reassembles chunks (crash recovery)', async () => {
    const f = new IDBFactory();
    const s = await Store.open(f, 'j');
    await s.beginSession({ sessionId: 'rec1', projectId: 'p', cueId: 'c', sampleRate: 48000, channels: 1, recordStart: 0, latencyMs: 0, startedAt: '', input: 'microphone', finished: false });
    for (let i = 0; i < 5; i++) await s.appendChunk('rec1', i, [Float32Array.from({ length: 4096 }, (_, k) => i + k / 1e6)]);
    s.close(); // simulate tab crash: no finishSession
    const s2 = await Store.open(f, 'j');
    const open = await s2.unfinishedSessions();
    expect(open.map(x => x.sessionId)).toEqual(['rec1']);
    const pcm = await s2.readSession('rec1');
    expect(pcm[0].length).toBe(5 * 4096);
    expect(pcm[0][4096 * 3]).toBe(3);
    await s2.finishSession('rec1');
    expect(await s2.unfinishedSessions()).toEqual([]);
    expect((await s2.readSession('rec1'))[0].length).toBe(0);
  });
});
