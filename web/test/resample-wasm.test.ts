import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { IbWasm } from '../src/engine/wasm';
import { resampleTo } from '../src/core/resample';

let w: IbWasm;
beforeAll(async () => { w = await IbWasm.fromBytes(readFileSync(new URL('../public/ib_engine.wasm', import.meta.url))); });

const tone = (y: Float32Array, f: number, fs: number) => {
  let re = 0, im = 0; const a = 2000, b = y.length - 2000;
  for (let i = a; i < b; i++) { re += y[i] * Math.cos(2 * Math.PI * f * i / fs); im += y[i] * Math.sin(2 * Math.PI * f * i / fs); }
  return 2 * Math.hypot(re, im) / (b - a);
};

describe('C++ resampler (wasm)', () => {
  it('matches the JS reference on speech-band content and is chunk-safe for long audio', () => {
    const fs = 44100, n = fs * 70;   // > 2 chunks of 30 s
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = 0.3 * Math.sin(2 * Math.PI * 300 * i / fs) + 0.2 * Math.sin(2 * Math.PI * 2500 * i / fs);
    const c = w.resampleTo(x, fs, 16000), j = resampleTo(x, fs, 16000);
    expect(Math.abs(c.length - j.length)).toBeLessThanOrEqual(1);
    expect(tone(c, 300, 16000)).toBeCloseTo(0.3, 2);
    expect(tone(c, 2500, 16000)).toBeCloseTo(0.2, 2);
    let maxDiff = 0; for (let i = 100; i < Math.min(c.length, j.length) - 100; i++) maxDiff = Math.max(maxDiff, Math.abs(c[i] - j[i]));
    expect(maxDiff).toBeLessThan(0.02);
  });
  it('is much faster than the JS version', () => {
    const x = new Float32Array(48000 * 60).map((_, i) => Math.sin(i * 0.01));
    let t = performance.now(); w.resampleTo(x, 48000, 16000); const cpp = performance.now() - t;
    t = performance.now(); resampleTo(x, 48000, 16000); const js = performance.now() - t;
    console.log(`60 s 48k->16k: C++/wasm ${cpp.toFixed(0)} ms, JS ${js.toFixed(0)} ms`);
    expect(cpp).toBeLessThan(js);
  });
});

import { StreamResampler } from '../src/core/mediadecode';
describe('streaming resampler (long films)', () => {
  it('gives the same samples as one pass, whatever the chunk sizes', () => {
    const fs = 44100, n = fs * 25;
    const x = new Float32Array(n).map((_, i) => 0.3 * Math.sin(2 * Math.PI * 523 * i / fs) + 0.1 * Math.sin(i * 0.37));
    const one = w.resampleTo(x, fs, 16000);
    const rs = new StreamResampler(w, fs);
    for (let o = 0, k = 0; o < n; k++) { const len = [1024, 960, 4096, 77][k % 4]; rs.push(x.slice(o, o + len)); o += len; }
    const st = rs.finish();
    expect(Math.abs(st.length - one.length)).toBeLessThanOrEqual(1);
    let md = 0; for (let i = 0; i < Math.min(st.length, one.length); i++) md = Math.max(md, Math.abs(st[i] - one[i]));
    expect(md).toBeLessThan(1e-4);
  });
});

describe('speech time-stretch (wasm)', () => {
  it('changes length by the factor and keeps the pitch', () => {
    const fs = 48000, n = fs * 2;
    const x = new Float32Array(n).map((_, i) => 0.4 * Math.sin(2 * Math.PI * 180 * i / fs));
    const [l, r] = w.stretchStereo(x, x, fs, 1.12);
    expect(Math.abs(l.length - Math.round(n * 1.12))).toBeLessThanOrEqual(1);
    let zc = 0; for (let i = 4801; i < l.length - 4800; i++) if ((l[i - 1] < 0) !== (l[i] < 0)) zc++;
    expect(zc / 2 / ((l.length - 9600) / fs)).toBeCloseTo(180, -1);
    expect(r).toEqual(l);
  });
});
