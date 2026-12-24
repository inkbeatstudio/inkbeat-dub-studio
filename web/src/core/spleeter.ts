// Vocal / background separation with Spleeter 2-stems (Deezer, MIT) exported to ONNX by sherpa-onnx
// (Apache-2.0). Model contract (sherpa-onnx offline-source-separation-spleeter): stereo 44.1 kHz, STFT
// magnitudes of the first 1024 bins, input [2, 1, 512, 1024], one model per source; the sources are
// recombined with a soft ratio mask on the complex STFT and inverted. Runs in a worker; no DOM.
import type { OrtLike, OrtSession } from './silero';

export const SP_RATE = 44100, NFFT = 4096, HOP = 1024, BINS = 1024, T = 512;
const NB = NFFT / 2 + 1;

// ---------- FFT (radix-2, in place) ----------
const tw = (() => { const re = new Float32Array(NFFT / 2), im = new Float32Array(NFFT / 2); for (let i = 0; i < NFFT / 2; i++) { re[i] = Math.cos(-2 * Math.PI * i / NFFT); im[i] = Math.sin(-2 * Math.PI * i / NFFT); } return { re, im }; })();
const rev = (() => { const r = new Uint32Array(NFFT); const bits = Math.log2(NFFT); for (let i = 0; i < NFFT; i++) { let x = i, y = 0; for (let b = 0; b < bits; b++) { y = (y << 1) | (x & 1); x >>= 1; } r[i] = y; } return r; })();
export function fft(re: Float32Array, im: Float32Array, inverse = false) {
  const n = NFFT;
  for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let s = 0; s < n; s += size) for (let k = 0; k < half; k++) {
      const wr = tw.re[k * step], wi = inverse ? -tw.im[k * step] : tw.im[k * step];
      const a = s + k, b = a + half;
      const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
      re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}
const win = (() => { const w = new Float32Array(NFFT); for (let i = 0; i < NFFT; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / NFFT); return w; })();   // periodic Hann

/** STFT of frames [f0, f0+n) of x (frame f starts at sample f*HOP). Output re/im [n][NB]. */
export function stft(x: Float32Array, f0: number, n: number): { re: Float32Array; im: Float32Array } {
  const re = new Float32Array(n * NB), im = new Float32Array(n * NB);
  const br = new Float32Array(NFFT), bi = new Float32Array(NFFT);
  for (let f = 0; f < n; f++) {
    const o = (f0 + f) * HOP;
    for (let i = 0; i < NFFT; i++) { const j = o + i; br[i] = j < x.length ? x[j] * win[i] : 0; bi[i] = 0; }
    fft(br, bi);
    re.set(br.subarray(0, NB), f * NB); im.set(bi.subarray(0, NB), f * NB);
  }
  return { re, im };
}

/** Overlap-add inverse of `stft` into y (with window-square normalisation accumulated in wsum). */
export function istftAdd(re: Float32Array, im: Float32Array, f0: number, n: number, y: Float32Array, wsum: Float32Array) {
  const br = new Float32Array(NFFT), bi = new Float32Array(NFFT);
  for (let f = 0; f < n; f++) {
    for (let k = 0; k < NB; k++) { br[k] = re[f * NB + k]; bi[k] = im[f * NB + k]; }
    for (let k = NB; k < NFFT; k++) { br[k] = br[NFFT - k]; bi[k] = -bi[NFFT - k]; }   // Hermitian
    fft(br, bi, true);
    const o = (f0 + f) * HOP;
    for (let i = 0; i < NFFT; i++) { const j = o + i; if (j < y.length) { y[j] += br[i] * win[i]; wsum[j] += win[i] * win[i]; } }
  }
}

export interface SpleeterModels { vocals: OrtSession & { inputNames?: string[]; outputNames?: string[] }; accompaniment: OrtSession & { inputNames?: string[]; outputNames?: string[] } }

/** Apply the soft "background" mask to the STFT of one chunk (n <= 512 frames) of both channels, in place.
 *  Above the model's 1024 bins (~11 kHz) the mask continues with the average of its top 64 bins. */
async function maskChunk(ort: OrtLike, m: SpleeterModels, sl: { re: Float32Array; im: Float32Array }, sr: { re: Float32Array; im: Float32Array }, n: number) {
  const inName = (x: SpleeterModels['vocals']) => x.inputNames?.[0] ?? 'x';
  const outName = (x: SpleeterModels['vocals']) => x.outputNames?.[0] ?? 'y';
  const mag = new Float32Array(2 * T * BINS);   // [2, 1, 512, 1024], zero-padded to 512 frames
  for (let c = 0; c < 2; c++) { const s = c ? sr : sl; for (let f = 0; f < n; f++) for (let k = 0; k < BINS; k++) { const i = f * NB + k; mag[(c * T + f) * BINS + k] = Math.hypot(s.re[i], s.im[i]); } }
  const feed = (x: SpleeterModels['vocals']) => ({ [inName(x)]: new ort.Tensor('float32', mag, [2, 1, T, BINS]) });
  const v = (await m.vocals.run(feed(m.vocals)))[outName(m.vocals)].data as Float32Array;
  const a = (await m.accompaniment.run(feed(m.accompaniment)))[outName(m.accompaniment)].data as Float32Array;
  for (let c = 0; c < 2; c++) {
    const s = c ? sr : sl;
    for (let f = 0; f < n; f++) {
      let top = 0;
      for (let k = 0; k < BINS; k++) {
        const i = (c * T + f) * BINS + k, vv = v[i] * v[i], aa = a[i] * a[i];
        const mask = (aa + 5e-11) / (vv + aa + 1e-10);
        if (k >= BINS - 64) top += mask / 64;
        s.re[f * NB + k] *= mask; s.im[f * NB + k] *= mask;
      }
      for (let k = BINS; k < NB; k++) { s.re[f * NB + k] *= top; s.im[f * NB + k] *= top; }
    }
  }
}

/**
 * Streaming background separation: push stereo 44.1 kHz audio in any block sizes, get finished
 * background audio back through `emit` in order. Memory stays at one 12 s chunk, so a feature film is
 * processed without holding it in RAM.
 */
export class SpleeterStream {
  private bl = new Float32Array(0); private br = new Float32Array(0);
  private tl = new Float32Array(NFFT); private tr = new Float32Array(NFFT); private tw = new Float32Array(NFFT);
  private pushed = 0; private emitted = 0;
  constructor(private ort: OrtLike, private m: SpleeterModels, private emit: (l: Float32Array, r: Float32Array) => void) {}
  private static cat(a: Float32Array, b: Float32Array) { const o = new Float32Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; }
  async push(l: Float32Array, r: Float32Array) {
    this.bl = SpleeterStream.cat(this.bl, l); this.br = SpleeterStream.cat(this.br, r); this.pushed += l.length;
    while (this.bl.length >= T * HOP + NFFT) await this.chunk(T, false);
  }
  async finish() {
    while (this.bl.length > 0) { const n = Math.min(T, Math.ceil(this.bl.length / HOP)); await this.chunk(n, this.bl.length <= T * HOP); }
  }
  private async chunk(n: number, last: boolean) {
    const sl = stft(this.bl, 0, n), sr = stft(this.br, 0, n);
    await maskChunk(this.ort, this.m, sl, sr, n);
    const len = n * HOP + NFFT;
    const ol = new Float32Array(len), or = new Float32Array(len), ws = new Float32Array(len), ws2 = new Float32Array(len);
    istftAdd(sl.re, sl.im, 0, n, ol, ws); istftAdd(sr.re, sr.im, 0, n, or, ws2);
    for (let i = 0; i < NFFT; i++) { ol[i] += this.tl[i]; or[i] += this.tr[i]; ws[i] += this.tw[i]; }
    const done = last ? Math.min(len, this.pushed - this.emitted) : n * HOP;
    const el = new Float32Array(done), er = new Float32Array(done);
    for (let i = 0; i < done; i++) { const w = ws[i] > 1e-6 ? ws[i] : 1; el[i] = ol[i] / w; er[i] = or[i] / w; }
    this.emit(el, er); this.emitted += done;
    this.tl.fill(0); this.tr.fill(0); this.tw.fill(0);
    if (!last) { this.tl.set(ol.subarray(n * HOP, n * HOP + NFFT)); this.tr.set(or.subarray(n * HOP, n * HOP + NFFT)); this.tw.set(ws.subarray(n * HOP, n * HOP + NFFT)); }
    this.bl = last ? new Float32Array(0) : this.bl.slice(n * HOP); this.br = last ? new Float32Array(0) : this.br.slice(n * HOP);
  }
}

/** Background (accompaniment) of a whole stereo 44.1 kHz signal (shorter videos). */
export async function separateBackground(ort: OrtLike, m: SpleeterModels, L: Float32Array, R: Float32Array, onProgress?: (f: number) => void, stop?: () => Promise<boolean> | boolean): Promise<[Float32Array, Float32Array]> {
  const outL = new Float32Array(L.length), outR = new Float32Array(R.length);
  let o = 0;
  const st = new SpleeterStream(ort, m, (l, r) => { const k = Math.min(l.length, outL.length - o); outL.set(l.subarray(0, k), o); outR.set(r.subarray(0, k), o); o += k; });
  const block = T * HOP;
  for (let i = 0; i < L.length; i += block) {
    await st.push(L.subarray(i, i + block), R.subarray(i, i + block));
    onProgress?.(Math.min(1, (i + block) / L.length));
    if (stop && (await stop())) return [outL, outR];
  }
  await st.finish();
  return [outL, outR];
}
