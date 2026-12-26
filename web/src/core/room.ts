// "Room match": estimate how reverberant the original dialogue is in a scene (decay time after the
// speech stops, and how loud that tail is) and turn it into reverb settings for the dub, so a dry home
// recording sits in the scene. Heuristic, conservative: unclear measurements give no reverb at all.

export interface RoomEstimate { t60: number; tailDb: number; offsets: number }

const frames = (x: Float32Array, rate: number, a: number, b: number, hop: number) => {
  const out: number[] = [];
  for (let o = Math.max(0, a); o + hop <= Math.min(x.length, b); o += hop) { let e = 0; for (let i = 0; i < hop; i++) e += x[o + i] * x[o + i]; out.push(10 * Math.log10(e / hop + 1e-12)); }
  return out;
};

/** Least-squares slope (dB per frame) and r². */
function fit(y: number[]) {
  const n = y.length, mx = (n - 1) / 2, my = y.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (i - mx) * (y[i] - my); sxx += (i - mx) ** 2; syy += (y[i] - my) ** 2; }
  const slope = sxy / sxx;
  return { slope, r2: syy > 0 ? (sxy * sxy) / (sxx * syy) : 0 };
}

/**
 * @param x       mono original dialogue (any rate)
 * @param regions speech regions [start, end] in samples of x (one scene)
 */
export function estimateRoom(x: Float32Array, rate: number, regions: [number, number][]): RoomEstimate | null {
  const hop = Math.round(rate * 0.01);
  const t60s: number[] = [], tails: number[] = [];
  const all = frames(x, rate, 0, x.length, hop).sort((a, b) => a - b);
  const floor = all.length ? all[Math.floor(all.length * 0.1)] : -120;
  for (const [a, b] of regions) {
    if (b - a < rate * 0.3) continue;
    const sp = frames(x, rate, a, b, hop); if (!sp.length) continue;
    const speechDb = sp.slice().sort((p, q) => p - q)[Math.floor(sp.length * 0.7)];
    const after = frames(x, rate, b - Math.round(rate * 0.05), b + Math.round(rate * 0.5), hop);
    // the direct sound ends where the level first falls 6 dB under the speech level
    const s0 = after.findIndex(v => v < speechDb - 6); if (s0 < 0) continue;
    const seg: number[] = [];
    for (let i = s0; i < after.length && seg.length < 35; i++) { if (after[i] < floor + 6) break; seg.push(after[i]); }
    if (seg.length >= 6 && seg[0] - seg[seg.length - 1] >= 10) {
      const f = fit(seg);
      if (f.slope < 0 && f.r2 > 0.7) t60s.push(Math.min(3, -60 / (f.slope * 100)));   // 100 frames per second
    }
    const tail = after.slice(s0, s0 + 15);
    if (tail.length) tails.push(10 * Math.log10(tail.reduce((q, v) => q + 10 ** (v / 10), 0) / tail.length) - speechDb);
  }
  if (t60s.length < 2) return null;
  const med = (v: number[]) => v.slice().sort((p, q) => p - q)[Math.floor(v.length / 2)];
  return { t60: med(t60s), tailDb: tails.length ? med(tails) : -40, offsets: t60s.length };
}

/** Reverb settings for the engine's reverb (feedback-comb design, average comb delay ~31 ms). */
export function roomToReverb(r: RoomEstimate): { size: number; damp: number; mix: number } | null {
  if (r.t60 < 0.25 || r.tailDb < -32) return null;          // dry scene: leave the dub dry
  const g = 10 ** (-3 * 0.031 / r.t60);                     // comb feedback for that decay time
  const size = Math.max(0, Math.min(1, (g - 0.7) / 0.28));
  const mix = Math.max(0.04, Math.min(0.25, 10 ** ((r.tailDb + 6) / 20) * 0.6));
  return { size, damp: 0.5, mix };
}
