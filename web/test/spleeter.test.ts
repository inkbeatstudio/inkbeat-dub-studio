import { describe, it, expect } from 'vitest';
import { separateBackground, stft, istftAdd, stft2, istft2Add, HOP, SpleeterStream } from '../src/core/spleeter';

class Tensor { constructor(public type: string, public data: Float32Array, public dims: number[]) {} }
const ort = { Tensor, InferenceSession: { create: async () => { throw new Error('unused'); } } } as any;
const session = (fn: (m: Float32Array) => Float32Array) => ({ inputNames: ['x'], outputNames: ['y'], run: async (f: any) => ({ y: { data: fn(f.x.data) } }) });

describe('Spleeter pipeline (mock models)', () => {
  it('STFT -> ISTFT reconstructs the signal', () => {
    const n = 44100 * 2, x = new Float32Array(n).map((_, i) => Math.sin(i * 0.05) * 0.5 + Math.sin(i * 0.31) * 0.2);
    const frames = Math.ceil(n / HOP), y = new Float32Array(n), ws = new Float32Array(n);
    const s = stft(x, 0, frames); istftAdd(s.re, s.im, 0, frames, y, ws);
    let md = 0; for (let i = 4096; i < n - 4096; i++) md = Math.max(md, Math.abs(y[i] / ws[i] - x[i]));
    expect(md).toBeLessThan(1e-4);
  });
  it('mask routes energy: "all background" keeps the signal, "all voice" removes it', async () => {
    const n = 44100 * 15, L = new Float32Array(n).map((_, i) => Math.sin(i * 0.02) * 0.4), R = L.slice();
    const keep = await separateBackground(ort, { vocals: session(m => new Float32Array(m.length)), accompaniment: session(m => m) }, L, R);
    let md = 0; for (let i = 8192; i < n - 8192; i++) md = Math.max(md, Math.abs(keep[0][i] - L[i]));
    expect(md).toBeLessThan(1e-3);
    const gone = await separateBackground(ort, { vocals: session(m => m), accompaniment: session(m => new Float32Array(m.length)) }, L, R);
    let e = 0; for (let i = 8192; i < n - 8192; i++) e = Math.max(e, Math.abs(gone[1][i]));
    expect(e).toBeLessThan(1e-3);
  });
  it('streaming in odd block sizes gives continuous output of the right length', async () => {
    const n = 44100 * 20 + 123, L = new Float32Array(n).map((_, i) => Math.sin(i * 0.013) * 0.3);
    const parts: Float32Array[] = [];
    const st = new SpleeterStream(ort, { vocals: session(m => new Float32Array(m.length)), accompaniment: session(m => m) }, l => parts.push(l));
    for (let i = 0; i < n; i += 9999) await st.push(L.subarray(i, i + 9999), L.subarray(i, i + 9999));
    await st.finish();
    const out = new Float32Array(parts.reduce((a, p) => a + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    expect(out.length).toBe(n);
    let md = 0; for (let i = 8192; i < n - 8192; i++) md = Math.max(md, Math.abs(out[i] - L[i]));
    expect(md).toBeLessThan(1e-3);
  });
  it('both channels in one FFT give the same spectra and the same reconstruction as one FFT per channel', () => {
    const n = 12, len = n * HOP + 4096;
    const a = new Float32Array(len).map((_, i) => Math.sin(i * 0.013) + 0.3 * Math.sin(i * 0.31));
    const b = new Float32Array(len).map((_, i) => 0.5 * Math.cos(i * 0.007) - 0.2 * Math.sin(i * 0.9));
    const [pl, pr] = stft2(a, b, 0, n), sl = stft(a, 0, n), sr = stft(b, 0, n);
    let e = 0; for (let i = 0; i < sl.re.length; i++) e = Math.max(e, Math.abs(pl.re[i] - sl.re[i]), Math.abs(pl.im[i] - sl.im[i]), Math.abs(pr.re[i] - sr.re[i]), Math.abs(pr.im[i] - sr.im[i]));
    expect(e).toBeLessThan(1e-3);
    const yl = new Float32Array(len), yr = new Float32Array(len), w = new Float32Array(len);
    istft2Add(pl, pr, 0, n, yl, yr, w);
    const zl = new Float32Array(len), zr = new Float32Array(len), w1 = new Float32Array(len), w2 = new Float32Array(len);
    istftAdd(sl.re, sl.im, 0, n, zl, w1); istftAdd(sr.re, sr.im, 0, n, zr, w2);
    let d = 0; for (let i = 0; i < len; i++) d = Math.max(d, Math.abs(yl[i] - zl[i]), Math.abs(yr[i] - zr[i]), Math.abs(w[i] - w1[i]));
    expect(d).toBeLessThan(1e-4);
  });
});
