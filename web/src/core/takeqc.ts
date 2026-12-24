// Take quality check (pure functions, no DOM): does the recorded speech fit the cue, is it too quiet,
// clipped, noisy, cut at the start or end? Gives a 0..100 score, plain-language issues and the best
// take of a cue. Also estimates how long a line of text takes to say, to warn before recording.

export type IssueCode = 'late' | 'early' | 'long' | 'short' | 'quiet' | 'loud' | 'clip' | 'noise' | 'cutStart' | 'cutEnd' | 'silent';
export interface TakeIssue { code: IssueCode; severity: 1 | 2 | 3; value?: number }
export interface TakeQc { score: number; issues: TakeIssue[]; speechStart: number; speechEnd: number; speechDb: number; noiseDb: number }

const db = (x: number) => 20 * Math.log10(Math.max(1e-9, x));

/** Frame RMS in dB (10 ms frames). */
export function frameDb(x: Float32Array, rate: number): Float32Array {
  const hop = Math.max(1, Math.round(rate * 0.01)), n = Math.floor(x.length / hop);
  const out = new Float32Array(n);
  for (let f = 0; f < n; f++) { let e = 0; const o = f * hop; for (let i = 0; i < hop; i++) e += x[o + i] * x[o + i]; out[f] = db(Math.sqrt(e / hop)); }
  return out;
}

/**
 * @param x       mono take audio (the whole clip)
 * @param rate    sample rate
 * @param cueStart cue start relative to the clip start (samples; the clip usually begins with pre-roll)
 * @param cueLen  cue length (samples)
 * @param clipped number of clipped samples reported by the engine analysis
 */
export function assessTake(x: Float32Array, rate: number, cueStart: number, cueLen: number, clipped = 0): TakeQc {
  const fdb = frameDb(x, rate);
  const hop = rate * 0.01;
  const sorted = Array.from(fdb).sort((a, b) => a - b);
  const noiseDb = sorted.length ? sorted[Math.floor(sorted.length * 0.1)] : -120;
  const peakFrame = sorted.length ? sorted[sorted.length - 1] : -120;
  const thr = Math.max(noiseDb + 12, peakFrame - 30, -55);
  let a = -1, b = -1;
  for (let f = 0; f < fdb.length; f++) if (fdb[f] > thr) { if (a < 0) a = f; b = f; }
  const issues: TakeIssue[] = [];
  if (a < 0 || peakFrame < -50) return { score: 0, issues: [{ code: 'silent', severity: 3 }], speechStart: 0, speechEnd: 0, speechDb: peakFrame, noiseDb };
  const speechStart = Math.round(a * hop), speechEnd = Math.round((b + 1) * hop);
  let sum = 0, cnt = 0; for (let f = a; f <= b; f++) if (fdb[f] > thr) { sum += 10 ** (fdb[f] / 10); cnt++; }
  const speechDb = 10 * Math.log10(sum / Math.max(1, cnt));
  const sec = (s: number) => s / rate;
  const startDiff = sec(speechStart - cueStart), endOver = sec(speechEnd - (cueStart + cueLen));
  const fit = (speechEnd - speechStart) / Math.max(1, cueLen);
  if (startDiff > 0.25) issues.push({ code: 'late', severity: startDiff > 0.6 ? 3 : 2, value: startDiff });
  if (startDiff < -0.3) issues.push({ code: 'early', severity: startDiff < -0.7 ? 3 : 2, value: -startDiff });
  if (endOver > 0.3) issues.push({ code: 'long', severity: endOver > 0.8 ? 3 : 2, value: endOver });
  else if (fit < 0.6) issues.push({ code: 'short', severity: fit < 0.4 ? 2 : 1, value: fit });
  if (speechDb < -36) issues.push({ code: 'quiet', severity: speechDb < -45 ? 3 : 2, value: speechDb });
  if (clipped > 0) issues.push({ code: 'clip', severity: clipped > rate * 0.002 ? 3 : 2, value: clipped });
  else if (peakFrame > -1.5) issues.push({ code: 'loud', severity: 1, value: peakFrame });
  if (speechDb - noiseDb < 25) issues.push({ code: 'noise', severity: speechDb - noiseDb < 15 ? 3 : 2, value: noiseDb });
  if (a <= 1 && fdb[0] > thr) issues.push({ code: 'cutStart', severity: 3 });
  if (b >= fdb.length - 2) issues.push({ code: 'cutEnd', severity: 2 });
  const penalty = issues.reduce((s, i) => s + [0, 8, 18, 35][i.severity], 0);
  return { score: Math.max(0, Math.min(100, 100 - penalty)), issues, speechStart, speechEnd, speechDb, noiseDb };
}

/** Best take: highest score; a newer take wins a tie. */
export function bestTake<T extends { id: string; number: number; qc?: { score: number } }>(takes: T[]): T | undefined {
  return takes.filter(t => t.qc).sort((x, y) => (y.qc!.score - x.qc!.score) || (y.number - x.number))[0];
}

/** Syllables in a line (vowel groups; Latin, Cyrillic and a fallback for other scripts). */
export function syllables(text: string): number {
  const clean = text.toLowerCase().replace(/\[[^\]]*\]|\([^)]*\)/g, ' ');
  const groups = clean.match(/[aeiouyаеєиіїоуюяэыё]+/g)?.length ?? 0;
  const cjk = clean.match(/[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/g)?.length ?? 0;   // ~1 syllable per character
  return groups + cjk;
}

/** Rough time to say the text at a natural dubbing pace (~5.5 syllables/s plus short pauses). */
export function speakSeconds(text: string): number {
  const s = syllables(text);
  if (!s) return 0;
  const pauses = (text.match(/[,;:—–-]/g)?.length ?? 0) * 0.15 + (text.match(/[.!?…]/g)?.length ?? 0) * 0.3;
  return s / 5.5 + pauses;
}

/** Warning when the text does not fit: how much longer than the cue and by how much to shorten. */
export function lengthCheck(text: string, cueSec: number): { needSec: number; ratio: number; shortenPct: number } | null {
  const need = speakSeconds(text);
  if (!need || cueSec <= 0) return null;
  const ratio = need / cueSec;
  return ratio > 1.15 ? { needSec: need, ratio, shortenPct: Math.round((1 - cueSec / need) * 100) } : null;
}
