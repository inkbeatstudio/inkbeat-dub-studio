// Pure helpers for ML-assisted preparation (unit-tested without models):
// cosine clustering of speaker embeddings and safe application of ASR / MT
// results to cues (never overwrites text the user typed).
import { Project, ID, byId } from './model';

export function normalize(v: Float32Array | number[]): number[] {
  const n = Math.sqrt(Array.from(v).reduce((s, x) => s + x * x, 0)) || 1;
  return Array.from(v, x => x / n);
}
const cosDist = (a: number[], b: number[]) => 1 - a.reduce((s, x, i) => s + x * b[i], 0);

/** Spherical k-means on L2-normalised embeddings; k chosen by silhouette (>= 0.25) when k = 0. */
export function clusterEmbeddings(vectors: (Float32Array | number[])[], k = 0, maxK = 8): { k: number; labels: number[]; silhouette: number } {
  const pts = vectors.map(normalize);
  const n = pts.length;
  if (!n) return { k: 0, labels: [], silhouette: 0 };
  const run = (kk: number) => {
    // farthest-point initialisation (deterministic)
    const cent: number[][] = [pts[0]];
    while (cent.length < kk) { let bi = 0, bd = -1; pts.forEach((p, i) => { const d = Math.min(...cent.map(c => cosDist(p, c))); if (d > bd) { bd = d; bi = i; } }); cent.push(pts[bi]); }
    let lab = new Array(n).fill(0);
    for (let it = 0; it < 40; it++) {
      const nl = pts.map(p => cent.reduce((b, c, j) => (cosDist(p, c) < cosDist(p, cent[b]) ? j : b), 0));
      const same = nl.every((l, i) => l === lab[i]); lab = nl;
      for (let j = 0; j < kk; j++) { const m = pts.filter((_, i) => lab[i] === j); if (m.length) cent[j] = normalize(m[0].map((_, d) => m.reduce((s, p) => s + p[d], 0))); }
      if (same && it) break;
    }
    return lab;
  };
  const sil = (lab: number[], kk: number) => {
    if (kk < 2) return 0;
    let s = 0;
    for (let i = 0; i < n; i++) {
      const own = pts.filter((_, j) => j !== i && lab[j] === lab[i]); if (!own.length) continue;
      const a = own.reduce((t, p) => t + cosDist(pts[i], p), 0) / own.length;
      let b = Infinity; for (let c = 0; c < kk; c++) { if (c === lab[i]) continue; const o = pts.filter((_, j) => lab[j] === c); if (o.length) b = Math.min(b, o.reduce((t, p) => t + cosDist(pts[i], p), 0) / o.length); }
      if (b < Infinity) s += (b - a) / Math.max(a, b, 1e-9);
    }
    return s / n;
  };
  if (k > 0) { const kk = Math.min(k, n); const l = run(kk); return { k: kk, labels: l, silhouette: sil(l, kk) }; }
  let best = { k: 1, labels: new Array(n).fill(0), silhouette: 0 };
  for (let kk = 2; kk <= Math.min(maxK, n - 1); kk++) { const l = run(kk); const s = sil(l, kk); if (s > best.silhouette + 0.02) best = { k: kk, labels: l, silhouette: s }; }
  return best.silhouette >= 0.25 ? best : { k: 1, labels: new Array(n).fill(0), silhouette: best.silhouette };
}

export interface TextResult { cueId: ID; text: string }

/** Fill `field` only where empty; mark provenance in notes. Returns number of cues changed. */
export function applyTexts(p: Project, results: TextResult[], field: 'original' | 'translation', tag: string): number {
  let n = 0;
  for (const r of results) {
    const c = byId(p.cues, r.cueId);
    const text = r.text.trim();
    if (!c || !text || c[field].trim()) continue;
    c[field] = text;
    if (!c.notes.includes(tag)) c.notes = (c.notes ? c.notes + ' · ' : '') + tag;
    n++;
  }
  return n;
}

/** Whisper sometimes hallucinates on silence/music: drop typical artefacts. */
export function cleanTranscript(t: string): string {
  const s = t.replace(/\s+/g, ' ').trim();
  if (!s) return '';
  if (/^[\[(].*[\])]$/.test(s)) return '';                        // [Music], (applause)
  if (/^(thank you( for watching)?|thanks for watching|subtitles by.*)\.?$/i.test(s)) return '';
  return s;
}
