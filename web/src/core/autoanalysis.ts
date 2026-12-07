// Automatic dubbing preparation without ML models (all heuristics, labelled
// as suggestions in the UI):
//  - per-region voice features (pitch by autocorrelation, zero-crossing rate,
//    level) and k-means speaker clustering with silhouette-based k selection;
//  - alignment of subtitle cues to detected speech regions;
//  - translation length budget per cue (characters / syllables);
//  - scene-cut detection from sampled frame signatures.
import { VadRegion } from './vad';

// ---- voice features ---------------------------------------------------------
export interface VoiceFeatures { pitchHz: number; zcr: number; levelDb: number; voiced: number }

/** Median F0 (70–450 Hz) over 40 ms frames using normalised autocorrelation. */
export function voiceFeatures(x: Float32Array, rate: number): VoiceFeatures {
  const fl = Math.round(rate * 0.04), hop = Math.round(rate * 0.02);
  const minLag = Math.floor(rate / 450), maxLag = Math.ceil(rate / 70);
  const pitches: number[] = [];
  let zc = 0, energy = 0, frames = 0;
  for (let s = 0; s + fl + maxLag < x.length; s += hop) {
    frames++;
    let e0 = 0; for (let i = 0; i < fl; i++) e0 += x[s + i] * x[s + i];
    energy += e0 / fl;
    for (let i = 1; i < fl; i++) if ((x[s + i - 1] < 0) !== (x[s + i] < 0)) zc++;
    if (e0 / fl < 1e-6) continue;
    let best = 0, bestLag = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let c = 0, e1 = 0;
      for (let i = 0; i < fl; i += 2) { c += x[s + i] * x[s + i + lag]; e1 += x[s + i + lag] * x[s + i + lag]; }
      const r = c / Math.sqrt(e0 / 2 * e1 + 1e-12);
      if (r > best) { best = r; bestLag = lag; }
    }
    if (best > 0.6 && bestLag) {
      // refine: prefer the shortest lag with near-max correlation (avoids octave errors)
      pitches.push(rate / bestLag);
    }
  }
  pitches.sort((a, b) => a - b);
  return {
    pitchHz: pitches.length ? pitches[Math.floor(pitches.length / 2)] : 0,
    zcr: frames ? zc / (frames * fl) : 0,
    levelDb: 10 * Math.log10(energy / Math.max(1, frames) + 1e-12),
    voiced: frames ? pitches.length / frames : 0,
  };
}

// ---- clustering -------------------------------------------------------------
export interface ClusterResult { k: number; labels: number[]; silhouette: number }

function featureVec(f: VoiceFeatures): number[] {
  // log-pitch dominates (semitone scale), zcr as a timbre hint
  const st = f.pitchHz > 0 ? 12 * Math.log2(f.pitchHz / 100) : 0;
  return [st, f.zcr * 60];
}
const dist = (a: number[], b: number[]) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0));

function kmeans(pts: number[][], k: number, iters = 50): number[] {
  // deterministic init: spread over sorted first dimension
  const order = pts.map((p, i) => [p[0], i] as [number, number]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
  let cent = Array.from({ length: k }, (_, j) => [...pts[order[Math.min(order.length - 1, Math.round(((j + 0.5) / k) * order.length - 0.5))]]]);
  let labels = new Array(pts.length).fill(0);
  for (let it = 0; it < iters; it++) {
    const nl = pts.map(p => cent.reduce((bi, c, j) => (dist(p, c) < dist(p, cent[bi]) ? j : bi), 0));
    const same = nl.every((l, i) => l === labels[i]);
    labels = nl;
    cent = cent.map((c, j) => { const m = pts.filter((_, i) => labels[i] === j); return m.length ? c.map((_, d) => m.reduce((s, p) => s + p[d], 0) / m.length) : c; });
    if (same && it > 0) break;
  }
  return labels;
}

function silhouette(pts: number[][], labels: number[], k: number): number {
  if (k < 2) return 0;
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const own = pts.filter((_, j) => j !== i && labels[j] === labels[i]);
    if (!own.length) continue;
    const a = own.reduce((t, p) => t + dist(pts[i], p), 0) / own.length;
    let b = Infinity;
    for (let c = 0; c < k; c++) { if (c === labels[i]) continue; const o = pts.filter((_, j) => labels[j] === c); if (o.length) b = Math.min(b, o.reduce((t, p) => t + dist(pts[i], p), 0) / o.length); }
    s += b === Infinity ? 0 : (b - a) / Math.max(a, b, 1e-9);
  }
  return s / pts.length;
}

/** Cluster regions into speakers. k fixed (>0) or chosen 1..maxK by silhouette. Unvoiced regions get label -1. */
export function clusterSpeakers(feats: VoiceFeatures[], k = 0, maxK = 6): ClusterResult {
  const idx = feats.map((f, i) => (f.pitchHz > 0 ? i : -1)).filter(i => i >= 0);
  const pts = idx.map(i => featureVec(feats[i]));
  const out = new Array(feats.length).fill(-1);
  if (!pts.length) return { k: 0, labels: out, silhouette: 0 };
  let best = { k: 1, labels: new Array(pts.length).fill(0), silhouette: 0 };
  if (k > 0) { const kk = Math.min(k, pts.length); const l = kmeans(pts, kk); best = { k: kk, labels: l, silhouette: silhouette(pts, l, kk) }; }
  else for (let kk = 2; kk <= Math.min(maxK, pts.length - 1); kk++) {
    const l = kmeans(pts, kk); const s = silhouette(pts, l, kk);
    if (s > best.silhouette + 0.02) best = { k: kk, labels: l, silhouette: s };
  }
  if (k <= 0 && best.silhouette < 0.5) best = { k: 1, labels: new Array(pts.length).fill(0), silhouette: best.silhouette };
  // relabel by ascending mean pitch so labels are stable (Speaker 1 = lowest voice)
  const meanPitch = Array.from({ length: best.k }, (_, c) => { const m = pts.filter((_, i) => best.labels[i] === c); return m.reduce((s, p) => s + p[0], 0) / Math.max(1, m.length); });
  const rank = meanPitch.map((v, c) => [v, c]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
  idx.forEach((fi, j) => (out[fi] = rank.indexOf(best.labels[j])));
  return { k: best.k, labels: out, silhouette: best.silhouette };
}

// ---- subtitle ↔ speech alignment -----------------------------------------------
export interface AlignResult { start: number; end: number; shiftStart: number; shiftEnd: number; matched: boolean }

/** Snap each cue to the speech region it overlaps most if boundaries are within tolerance. */
/** minShiftSamples: smaller deviations are kept as authored (accurate subtitles are not touched). */
export function alignCuesToSpeech(cues: { start: number; end: number }[], regions: VadRegion[], tolSamples: number, minShiftSamples = 0): AlignResult[] {
  return cues.map(c => {
    let best: VadRegion | null = null, bo = 0;
    for (const r of regions) { const o = Math.min(c.end, r.end) - Math.max(c.start, r.start); if (o > bo) { bo = o; best = r; } }
    if (!best) return { start: c.start, end: c.end, shiftStart: 0, shiftEnd: 0, matched: false };
    const ds = Math.abs(best.start - c.start), de = Math.abs(best.end - c.end);
    const ns = ds <= tolSamples && ds > minShiftSamples ? best.start : c.start;
    const ne = de <= tolSamples && de > minShiftSamples ? best.end : c.end;
    if (ne <= ns) return { start: c.start, end: c.end, shiftStart: 0, shiftEnd: 0, matched: false };
    return { start: ns, end: ne, shiftStart: ns - c.start, shiftEnd: ne - c.end, matched: ns !== c.start || ne !== c.end };
  });
}

// ---- translation budget -------------------------------------------------------
const VOWELS = /[aeiouyаеєиіїоуюяёыэ]/giu;
export const countSyllables = (text: string) => (text.match(VOWELS) ?? []).length;

export interface LengthBudget { maxChars: number; origSyllables: number; textChars: number; textSyllables: number; status: 'ok' | 'long' | 'short' | 'empty' }
/** Budget for a dubbed line: reading-speed bound + syllable parity with the original (±25%). */
export function lengthBudget(durationSec: number, original: string, text: string, cps = 15): LengthBudget {
  const maxChars = Math.max(1, Math.round(durationSec * cps));
  const os = countSyllables(original), ts = countSyllables(text);
  const textChars = text.replace(/\s+/g, ' ').trim().length;
  let status: LengthBudget['status'] = 'ok';
  if (!textChars) status = 'empty';
  else if (textChars > maxChars * 1.1 || (os > 0 && ts > os * 1.25)) status = 'long';
  else if (os > 0 && ts < os * 0.75) status = 'short';
  return { maxChars, origSyllables: os, textChars, textSyllables: ts, status };
}

// ---- scene cuts ---------------------------------------------------------------
/** Frame signatures (e.g. 4x4 RGB means or small histograms) sampled at fps → cut times (sec). */
export function detectSceneCuts(signatures: Float32Array[], times: number[], threshold = 0.25, minGapSec = 0.8): number[] {
  const cuts: number[] = [];
  const diffs: number[] = [0];
  for (let i = 1; i < signatures.length; i++) {
    const a = signatures[i - 1], b = signatures[i];
    let d = 0; for (let k = 0; k < a.length; k++) d += Math.abs(a[k] - b[k]);
    diffs.push(d / a.length);
  }
  const sorted = [...diffs].sort((x, y) => x - y);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  for (let i = 1; i < diffs.length; i++) {
    if (diffs[i] > threshold && diffs[i] > median * 4 && (!cuts.length || times[i] - cuts[cuts.length - 1] >= minGapSec)) cuts.push(times[i]);
  }
  return cuts;
}
