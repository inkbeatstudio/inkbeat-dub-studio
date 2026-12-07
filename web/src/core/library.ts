// Glossary (terminology consistency), media library (usage / lineage / safe
// cleanup / relink) and loudness target matching — pure functions.
import { Project, ID, byId, MediaAsset } from './model';

// ---- Glossary -------------------------------------------------------------
export interface GlossaryTerm { id: ID; source: string; target: string; note: string }
export interface GlossaryIssue { cueId: string; number: number; term: GlossaryTerm; message: string }

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function termRegex(term: string): RegExp {
  // word-boundary aware for letters incl. Cyrillic
  return new RegExp(`(^|[^\\p{L}\\p{N}])${esc(term.trim())}(?=$|[^\\p{L}\\p{N}])`, 'iu');
}
export function findTerms(text: string, glossary: GlossaryTerm[]): GlossaryTerm[] {
  return glossary.filter(g => g.source.trim() && termRegex(g.source).test(text));
}
/** Cue whose original contains a term but whose translated line lacks the agreed target. */
export function checkGlossary(p: Project): GlossaryIssue[] {
  const g = p.glossary ?? [];
  const out: GlossaryIssue[] = [];
  for (const c of p.cues) {
    const tr = c.approved || c.adapted || c.translation;
    if (!tr.trim()) continue;
    for (const term of findTerms(c.original, g)) {
      if (!term.target.trim()) continue;
      if (!termRegex(term.target).test(tr)) out.push({ cueId: c.id, number: c.number, term, message: `“${term.source}” should be translated as “${term.target}”` });
    }
  }
  return out;
}

// ---- Media library --------------------------------------------------------
export interface MediaUsage { media: MediaAsset; clips: number; takes: number; video: boolean; children: number; original: boolean }
const ORIGINAL_SOURCES = new Set(['import', 'recording', 'recovered', 'fixture']);

export function mediaUsage(p: Project): MediaUsage[] {
  return p.media.map(m => ({
    media: m,
    clips: p.clips.filter(c => c.mediaId === m.id).length,
    takes: p.takes.filter(t => t.mediaId === m.id).length,
    video: p.video?.mediaId === m.id,
    children: p.media.filter(x => x.parentId === m.id).length,
    original: ORIGINAL_SOURCES.has(m.source),
  }));
}
/** Processed/rendered copies that nothing references (originals are never candidates). */
export function unusedProcessed(p: Project): MediaAsset[] {
  return mediaUsage(p).filter(u => !u.original && !u.clips && !u.takes && !u.video && !u.children).map(u => u.media);
}
export function removeMedia(p: Project, ids: ID[]) {
  const set = new Set(ids);
  for (const id of set) {
    const u = mediaUsage(p).find(x => x.media.id === id);
    if (!u) continue;
    if (u.original) throw new Error(`Refusing to remove original media ${u.media.name}`);
    if (u.clips || u.takes || u.video || u.children) throw new Error(`Media ${u.media.name} is still in use`);
  }
  p.media = p.media.filter(m => !set.has(m.id));
}
/** Match missing media to candidate files by checksum, then by name+size. */
export function matchMissing(missing: MediaAsset[], files: { name: string; size: number; checksum?: string }[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of missing) {
    let i = m.checksum ? files.findIndex(f => f.checksum && f.checksum === m.checksum) : -1;
    if (i < 0) i = files.findIndex(f => f.name === m.name && f.size === m.size);
    if (i >= 0) out.set(m.id, i);
  }
  return out;
}

// ---- Loudness target -------------------------------------------------------
export function loudnessCorrection(measuredLufs: number, truePeakDb: number, targetLufs: number, maxTruePeak: number) {
  if (measuredLufs < -150) return null;
  const gainDb = Math.round((targetLufs - measuredLufs) * 10) / 10;
  const predictedTp = truePeakDb + gainDb;
  return { gainDb, predictedTp, needLimiter: predictedTp > maxTruePeak, ceiling: Math.round((maxTruePeak - 0.3) * 10) / 10 };
}

export function retakeRows(p: Project): unknown[][] {
  const rows: unknown[][] = [['cue_id', 'number', 'character', 'actor', 'line', 'status', 'notes', 'takes', 'best_rating']];
  for (const c of p.cues) {
    const takes = p.takes.filter(t => t.cueId === c.id);
    if (c.status === 'approved') continue;
    const ch = byId(p.characters, c.characterId);
    rows.push([c.id, c.number, ch?.name ?? '', ch?.actor ?? '', c.approved || c.adapted || c.translation || c.original, takes.length ? c.status : 'not recorded', c.notes, takes.length, Math.max(0, ...takes.map(t => t.rating))]);
  }
  return rows;
}
