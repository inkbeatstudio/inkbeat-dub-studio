import { describe, it, expect } from 'vitest';
import { separateBackground, stft, istftAdd, HOP, SpleeterStream } from '../src/core/spleeter';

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
});
