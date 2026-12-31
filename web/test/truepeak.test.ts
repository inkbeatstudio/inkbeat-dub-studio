import { describe, it, expect } from 'vitest';
import { LoudnessMeter } from '../src/core/loudness';

function reference(x: Float32Array): number {
  const N = 12, P = 4, rows: number[][] = [];
  for (let p = 1; p < P; p++) { const r: number[] = []; for (let k = 0; k < 2 * N; k++) { const t = k - N + 1 - p / P; r.push(Math.sin(Math.PI * t) / (Math.PI * t) * (0.5 + 0.5 * Math.cos(Math.PI * t / N))); } rows.push(r); }
  const buf = new Float32Array(23 + x.length); buf.set(x, 23);
  let peak = 0;
  for (let i = 0; i < x.length; i++) {
    peak = Math.max(peak, Math.abs(x[i]));
    for (const r of rows) { let y = 0; for (let k = 0; k < 24; k++) y += r[k] * buf[i + k]; peak = Math.max(peak, Math.abs(y)); }
  }
  return 20 * Math.log10(peak);
}

describe('true peak in blocks', () => {
  it('equals the full oversampled computation for any block size, including inter-sample peaks', () => {
    const n = 48000 * 3;
    const x = new Float32Array(n).map((_, i) => (i > 70000 && i < 70100 ? 0.95 * Math.sin(i * Math.PI / 2 + Math.PI / 4) : 0.2 * Math.sin(i * 0.031)) + 0.01 * Math.sin(i * 1.7));
    for (const block of [4800, 1000, 333]) {
      const m = new LoudnessMeter(48000, 2);
      for (let o = 0; o < n; o += block) m.push([x.subarray(o, o + block), x.subarray(o, o + block)]);
      expect(Math.abs(m.truePeakDb() - reference(x))).toBeLessThan(1e-4);
    }
    expect(reference(x)).toBeGreaterThan(20 * Math.log10(0.95));
  });
});

import { LookaheadLimiter } from '../src/core/loudness';
function oldLimiter(fs: number, gainDb: number, ceilingDb: number, L: Float32Array, R: Float32Array) {
  const la = Math.round(fs * 5 / 1000), rel = Math.exp(-1 / (fs * 0.12)), g = 10 ** (gainDb / 20), ceil = 10 ** (ceilingDb / 20);
  const bl = new Float32Array(la), br = new Float32Array(la), peaks = new Float32Array(la); let w = 0, filled = 0, env = 1;
  for (let i = 0; i < L.length; i++) {
    const l = L[i] * g, r = R[i] * g; peaks[w] = Math.max(Math.abs(l), Math.abs(r));
    let mx = 0; for (let k = 0; k < la; k++) if (peaks[k] > mx) mx = peaks[k];
    const need = mx > ceil ? ceil / mx : 1; env = need < env ? need : need + (env - need) * rel;
    const ol = bl[w], or = br[w]; bl[w] = l; br[w] = r; w = (w + 1) % la;
    if (filled < la) { filled++; L[i] = 0; R[i] = 0; continue; }
    L[i] = Math.max(-ceil, Math.min(ceil, ol * env)); R[i] = Math.max(-ceil, Math.min(ceil, or * env));
  }
}
describe('look-ahead limiter', () => {
  it('gives exactly the same output as the straightforward window scan', () => {
    const n = 48000 * 2;
    const a = new Float32Array(n).map((_, i) => 0.6 * Math.sin(i * 0.01) * (1 + Math.sin(i * 0.0003)) + (i % 9000 < 40 ? 0.9 : 0));
    const b = a.map((v, i) => v * 0.7 + 0.1 * Math.sin(i * 0.2));
    const [l1, r1, l2, r2] = [a.slice(), b.slice(), a.slice(), b.slice()];
    oldLimiter(48000, 4, -1.5, l1, r1);
    const lim = new LookaheadLimiter(48000, 4, -1.5);
    for (let o = 0; o < n; o += 3000) lim.process(l2.subarray(o, o + 3000), r2.subarray(o, o + 3000));
    let d = 0; for (let i = 0; i < n; i++) d = Math.max(d, Math.abs(l1[i] - l2[i]), Math.abs(r1[i] - r2[i]));
    expect(d).toBe(0);
    expect(lim.engaged).toBe(true);
  });
});
