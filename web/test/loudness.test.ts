import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { IbWasm } from '../src/engine/wasm';
import { LoudnessMeter, LookaheadLimiter, normalisationPlan } from '../src/core/loudness';

let w: IbWasm;
beforeAll(async () => { w = await IbWasm.fromBytes(readFileSync(new URL('../public/ib_engine.wasm', import.meta.url))); });

describe('streaming loudness (BS.1770)', () => {
  it('1 kHz sine at -20 dBFS per channel (stereo) reads about -20 LUFS... and matches the C++ meter', () => {
    const fs = 48000, n = fs * 10, a = 10 ** (-20 / 20) * Math.SQRT2;   // -20 dBFS RMS
    const L = new Float32Array(n).map((_, i) => a * Math.sin(2 * Math.PI * 1000 * i / fs));
    const m = new LoudnessMeter(fs, 2);
    for (let o = 0; o < n; o += 4800) m.push([L.subarray(o, o + 4800), L.subarray(o, o + 4800)]);
    const cpp = w.analyze([L, L], fs);
    expect(Math.abs(m.integrated() - cpp.integratedLufs)).toBeLessThan(0.2);
    expect(Math.abs(m.integrated() - (-16.99))).toBeLessThan(0.3);   // two channels add +3 dB to -20 LUFS mono
  });
  it('gates silence and quiet parts like the C++ meter on a programme-like signal', () => {
    const fs = 48000, n = fs * 20;
    const L = new Float32Array(n), R = new Float32Array(n);
    let s = 3; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5);
    for (let i = 0; i < n; i++) { const t = i / fs, env = t < 5 ? 0 : t < 12 ? 0.3 : 0.03; L[i] = env * rnd(); R[i] = env * 0.8 * rnd(); }
    const m = new LoudnessMeter(fs, 2); m.push([L, R]);
    expect(Math.abs(m.integrated() - w.analyze([L, R], fs).integratedLufs)).toBeLessThan(0.3);
  });
  it('true peak is at least the sample peak and close to the C++ estimate', () => {
    const fs = 48000, n = fs; const L = new Float32Array(n).map((_, i) => 0.9 * Math.sin(2 * Math.PI * 11025 * i / fs + 0.7));
    const m = new LoudnessMeter(fs, 1); m.push([L]);
    const cpp = w.analyze([L], fs).truePeakDb;
    expect(m.truePeakDb()).toBeGreaterThanOrEqual(20 * Math.log10(0.9) - 0.6);
    expect(Math.abs(m.truePeakDb() - cpp)).toBeLessThan(0.6);
  });
});

describe('normalisation', () => {
  it('plans gain to the target and limits when peaks would pass the ceiling', () => {
    expect(normalisationPlan(-30, -12, -23, -1)).toMatchObject({ gainDb: 7, limit: false });
    expect(normalisationPlan(-20, -3, -14, -1)).toMatchObject({ gainDb: 6, limit: true });
  });
  it('limiter keeps samples under the ceiling and reaches the target loudness', () => {
    const fs = 48000, n = fs * 8;
    const L = new Float32Array(n).map((_, i) => 0.25 * Math.sin(2 * Math.PI * 220 * i / fs) * (i % fs < fs * 0.05 ? 3.5 : 1)), R = L.slice();
    const m0 = new LoudnessMeter(fs, 2); m0.push([L, R]);
    const plan = normalisationPlan(m0.integrated(), m0.truePeakDb(), -14, -1);
    const lim = new LookaheadLimiter(fs, plan.gainDb, plan.ceilingDb);
    for (let o = 0; o < n; o += 1000) lim.process(L.subarray(o, o + 1000), R.subarray(o, o + 1000));
    let pk = 0; for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(L[i]));
    expect(20 * Math.log10(pk)).toBeLessThanOrEqual(plan.ceilingDb + 0.01);
    const m1 = new LoudnessMeter(fs, 2); m1.push([L, R]);
    expect(Math.abs(m1.integrated() - (-14))).toBeLessThan(0.8);
  });
});
