// Lightweight energy-based voice activity detection (no ML). Produces
// speech-region *suggestions* with a heuristic confidence. It cannot tell
// speech from music/SFX reliably; results must be reviewed.

export interface VadRegion { start: number; end: number; confidence: number; meanDb: number }
export interface VadOptions { frameMs: number; thresholdDb: number; minSpeechMs: number; minSilenceMs: number; padMs: number; bandLimit: boolean }
export const DEFAULT_VAD: VadOptions = { frameMs: 20, thresholdDb: 10, minSpeechMs: 250, minSilenceMs: 300, padMs: 80, bandLimit: true };

/** x: mono samples. Returns regions in samples. */
export function detectSpeech(x: Float32Array, rate: number, opt: Partial<VadOptions> = {}): VadRegion[] {
  const o = { ...DEFAULT_VAD, ...opt };
  const fl = Math.max(1, Math.round((o.frameMs * rate) / 1000));
  const n = Math.floor(x.length / fl);
  if (n === 0) return [];
  // Crude speech band emphasis: one-pole HP (~150 Hz) then LP (~4 kHz).
  let y = x;
  if (o.bandLimit) {
    y = new Float32Array(x.length);
    const ah = Math.exp((-2 * Math.PI * 150) / rate), al = Math.exp((-2 * Math.PI * 4000) / rate);
    let hp = 0, px = 0, lp = 0;
    for (let i = 0; i < x.length; i++) { hp = ah * (hp + x[i] - px); px = x[i]; lp = al * lp + (1 - al) * hp; y[i] = lp; }
  }
  const db = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let s = 0; for (let i = f * fl; i < (f + 1) * fl; i++) s += y[i] * y[i];
    db[f] = 10 * Math.log10(s / fl + 1e-12);
  }
  const sorted = Array.from(db).sort((a, b) => a - b);
  const floor = sorted[Math.floor(0.1 * (n - 1))];
  const thr = Math.max(floor + o.thresholdDb, -60);
  const raw: [number, number][] = [];
  let s0 = -1;
  for (let f = 0; f <= n; f++) {
    const on = f < n && db[f] > thr;
    if (on && s0 < 0) s0 = f;
    if (!on && s0 >= 0) { raw.push([s0, f]); s0 = -1; }
  }
  // merge short gaps, drop short bursts
  const minSil = Math.round(o.minSilenceMs / o.frameMs), minSp = Math.round(o.minSpeechMs / o.frameMs);
  const merged: [number, number][] = [];
  for (const r of raw) {
    const last = merged[merged.length - 1];
    if (last && r[0] - last[1] < minSil) last[1] = r[1]; else merged.push([...r]);
  }
  const pad = Math.round((o.padMs * rate) / 1000);
  return merged.filter(r => r[1] - r[0] >= minSp).map(([a, b]) => {
    let s = 0; for (let f = a; f < b; f++) s += db[f];
    const mean = s / (b - a);
    return { start: Math.max(0, a * fl - pad), end: Math.min(x.length, b * fl + pad), meanDb: mean, confidence: Math.max(0.05, Math.min(0.95, (mean - thr) / 20)) };
  });
}

/** First speech onset (samples) — used to suggest take alignment. */
export function firstOnset(x: Float32Array, rate: number, opt: Partial<VadOptions> = {}): number | null {
  const r = detectSpeech(x, rate, { ...opt, padMs: 0, minSpeechMs: 120 });
  return r.length ? r[0].start : null;
}

export function mixToMono(chs: Float32Array[]): Float32Array {
  if (chs.length === 1) return chs[0];
  const out = new Float32Array(chs[0].length);
  for (const c of chs) for (let i = 0; i < out.length; i++) out[i] += c[i] / chs.length;
  return out;
}
