// Typed wrapper over ib_engine.wasm (shared C++ engine). Works in browsers,
// AudioWorkletGlobalScope and Node (unit tests).
import { FX_COUNT } from './fxparams';

export const ABI_VERSION = 6;

export interface IbExports {
  memory: WebAssembly.Memory;
  ib_abi_version(): number; ib_fx_param_count(): number; ib_analysis_size(): number; ib_max_tracks(): number;
  ib_malloc(n: number): number; ib_free(p: number): void; ib_heap_used(): number;
  ib_engine_create(rate: number, block: number): number; ib_engine_destroy(e: number): void;
  ib_engine_buffer_alloc(e: number, frames: number, ch: number): number; ib_engine_buffer_ptr(e: number, id: number, ch: number): number;
  ib_engine_buffer_free(e: number, id: number): void; ib_engine_clear_clips(e: number): void;
  ib_engine_set_track(e: number, t: number, gainDb: number, pan: number, mute: number, solo: number, phase: number): void;
  ib_engine_add_clip(e: number, t: number, buf: number, start: number, src: number, len: number, gainDb: number, fi: number, fo: number, muted: number): number;
  ib_engine_set_automation(e: number, t: number, pos: number, db: number, n: number): number;
  ib_engine_set_pan_automation(e: number, t: number, pos: number, pan: number, n: number): number;
  ib_engine_set_sends(e: number, t: number, a: number, b: number): void; ib_engine_set_bus_gain(e: number, bus: number, db: number): void;
  ib_dehum(x: number, n: number, fs: number, f0: number, h: number, q: number): number; ib_declick(x: number, n: number, thr: number, w: number): number;
  ib_time_stretch(x: number, n: number, y: number, m: number, win: number): number; ib_pitch_shift(x: number, n: number, y: number, semis: number, win: number): number;
  ib_resample(x: number, n: number, y: number, m: number): number;
  ib_resample_sinc(x: number, n: number, from: number, to: number, start: number, y: number, m: number): number;
  ib_stretch_stereo(l: number, r: number, n: number, rate: number, factor: number, ol: number, or: number, m: number): number; ib_spectrogram(x: number, n: number, fft: number, hop: number, out: number, maxFrames: number): number;
  ib_match_eq(x: number, n: number, ref: number, nRef: number, fs: number, maxDb: number, curve: number): number; ib_dereverb(x: number, n: number, fs: number, rt60: number, red: number): number;
  ib_engine_fx_params(e: number, t: number): number; ib_engine_fx_commit(e: number, t: number): void; ib_engine_fx_reset(e: number): void;
  ib_engine_fx_response_db(e: number, t: number, f: number): number; ib_engine_set_master_gain(e: number, db: number): void;
  ib_engine_render(e: number, pos: number, frames: number, l: number, r: number): void; ib_engine_meters(e: number, out: number): number;
  ib_analyze(l: number, r: number, frames: number, fs: number, out: number): void;
  ib_peaks(x: number, frames: number, spp: number, out: number): number;
  ib_denoise(x: number, frames: number, ns: number, nl: number, red: number, sens: number): number;
  ib_process_fx(params: number, l: number, r: number, frames: number, fs: number): number;
  ib_fx_defaults(p: number): void;
}

export const mathImports = { env: { sin: Math.sin, cos: Math.cos, tan: Math.tan, exp: Math.exp, log: Math.log, pow: Math.pow } };

export interface Analysis {
  peakDb: number; rmsDb: number; integratedLufs: number; lra: number; truePeakDb: number; dcOffset: number;
  noiseFloorDb: number; crestDb: number; momentaryMaxLufs: number; shortTermMaxLufs: number; clippedSamples: number; durationSec: number;
}
const ANALYSIS_KEYS: (keyof Analysis)[] = ['peakDb', 'rmsDb', 'integratedLufs', 'lra', 'truePeakDb', 'dcOffset', 'noiseFloorDb', 'crestDb', 'momentaryMaxLufs', 'shortTermMaxLufs', 'clippedSamples', 'durationSec'];

export class IbWasm {
  constructor(public x: IbExports) {
    const v = x.ib_abi_version();
    if (v !== ABI_VERSION) throw new Error(`Engine ABI mismatch: wasm ${v}, app ${ABI_VERSION}`);
    if (x.ib_fx_param_count() !== FX_COUNT) throw new Error('FX parameter layout mismatch');
  }
  static async fromBytes(bytes: BufferSource | WebAssembly.Module): Promise<IbWasm> {
    const inst = bytes instanceof WebAssembly.Module
      ? await WebAssembly.instantiate(bytes, mathImports)
      : (await WebAssembly.instantiate(bytes, mathImports)).instance;
    return new IbWasm((inst as WebAssembly.Instance).exports as unknown as IbExports);
  }
  get f32() { return new Float32Array(this.x.memory.buffer); }  // re-create after any allocation
  alloc(floats: number): number { const p = this.x.ib_malloc(floats * 4); if (!p) throw new Error('wasm out of memory'); return p; }
  free(p: number) { this.x.ib_free(p); }
  write(ptr: number, data: Float32Array) { this.f32.set(data, ptr >> 2); }
  read(ptr: number, n: number): Float32Array { return this.f32.slice(ptr >> 2, (ptr >> 2) + n); }
  /** Anti-aliased resample (C++ polyphase sinc, SIMD). Long audio is processed in chunks so wasm
   *  memory stays small (a 2-hour film never needs more than ~2 x 30 s of samples inside wasm). */
  resampleTo(x: Float32Array, from: number, to: number, onProgress?: (f: number) => void): Float32Array {
    if (from === to) return x;
    const ratio = from / to, total = Math.floor(x.length / ratio + 1e-9);
    const y = new Float32Array(total);
    const CH = Math.max(1024, Math.round(30 * to));
    const inCap = Math.ceil(CH * ratio) + 256;
    const px = this.alloc(inCap), py = this.alloc(CH);
    try {
      for (let o0 = 0; o0 < total; o0 += CH) {
        const o1 = Math.min(total, o0 + CH);
        const in0 = Math.max(0, Math.floor(o0 * ratio) - 64), in1 = Math.min(x.length, Math.ceil(o1 * ratio) + 64);
        this.write(px, x.subarray(in0, in1));
        const got = this.x.ib_resample_sinc(px, in1 - in0, from, to, o0 * ratio - in0, py, o1 - o0);
        y.set(this.f32.subarray(py >> 2, (py >> 2) + got), o0);
        onProgress?.(o1 / total);
      }
    } finally { this.free(px); this.free(py); }
    return y;
  }
  /** Speech time-stretch, pitch preserved; both channels share frame positions (stereo stays coherent). */
  stretchStereo(l: Float32Array, r: Float32Array | null, rate: number, factor: number): Float32Array[] {
    const n = l.length, m = Math.round(n * factor) + 8;
    const pl = this.alloc(n), pr = r ? this.alloc(n) : 0, ol = this.alloc(m), or = r ? this.alloc(m) : 0;
    try {
      this.write(pl, l); if (r) this.write(pr, r);
      const got = this.x.ib_stretch_stereo(pl, pr, n, rate, factor, ol, or, m);
      return r ? [this.read(ol, got), this.read(or, got)] : [this.read(ol, got)];
    } finally { this.free(pl); this.free(ol); if (r) { this.free(pr); this.free(or); } }
  }
  /** Resample `count` outputs of x where output i sits at input position start + i * from / to. */
  resampleWindow(x: Float32Array, from: number, to: number, start: number, count: number): Float32Array {
    const px = this.alloc(x.length || 1), py = this.alloc(count || 1);
    try { this.write(px, x); const got = this.x.ib_resample_sinc(px, x.length, from, to, start, py, count); return this.read(py, got); }
    finally { this.free(px); this.free(py); }
  }
  withBuffers<T>(arrays: Float32Array[], fn: (ptrs: number[]) => T): T {
    const ptrs = arrays.map(a => { const p = this.alloc(a.length || 1); this.write(p, a); return p; });
    try { return fn(ptrs); } finally { ptrs.forEach(p => this.free(p)); }
  }

  analyze(chs: Float32Array[], rate: number): Analysis {
    const n = chs[0]?.length ?? 0;
    const outP = this.alloc(12);
    try {
      return this.withBuffers(chs.slice(0, 2), ptrs => {
        this.x.ib_analyze(ptrs[0], ptrs[1] ?? 0, n, rate, outP);
        const v = this.read(outP, 12);
        const a = {} as Analysis; ANALYSIS_KEYS.forEach((k, i) => (a[k] = v[i])); return a;
      });
    } finally { this.free(outP); }
  }
  peaks(x: Float32Array, spp: number): Float32Array {
    const count = Math.ceil(x.length / Math.max(1, spp));
    const outP = this.alloc(count * 2);
    try { return this.withBuffers([x], ([p]) => { const k = this.x.ib_peaks(p, x.length, spp, outP); return this.read(outP, k * 2); }); }
    finally { this.free(outP); }
  }
  denoise(x: Float32Array, noiseStart: number, noiseLen: number, reductionDb: number, sensitivity = 1.5): Float32Array {
    return this.withBuffers([x], ([p]) => {
      const rc = this.x.ib_denoise(p, x.length, noiseStart, noiseLen, reductionDb, sensitivity);
      if (rc !== 0) throw new Error(rc === -1 ? 'Denoise needs at least ~43 ms of audio and noise profile' : 'Noise region outside clip');
      return this.read(p, x.length);
    });
  }
  processFx(params: number[], chs: Float32Array[], rate: number): Float32Array[] {
    const L = chs[0], R = chs[1] ?? chs[0];
    const pp = this.alloc(FX_COUNT);
    try {
      this.write(pp, Float32Array.from(params));
      return this.withBuffers([L, R], ([pl, pr]) => {
        if (this.x.ib_process_fx(pp, pl, pr, L.length, rate) !== 0) throw new Error('processFx failed');
        return [this.read(pl, L.length), this.read(pr, L.length)];
      });
    } finally { this.free(pp); }
  }
  dehum(x: Float32Array, rate: number, f0: number, harmonics = 8, q = 30): { out: Float32Array; notches: number } {
    return this.withBuffers([x], ([p]) => { const k = this.x.ib_dehum(p, x.length, rate, f0, harmonics, q); if (k < 0) throw new Error('Invalid hum frequency'); return { out: this.read(p, x.length), notches: k }; });
  }
  declick(x: Float32Array, threshold = 6, maxWidth = 64): { out: Float32Array; clicks: number } {
    return this.withBuffers([x], ([p]) => { const k = this.x.ib_declick(p, x.length, threshold, maxWidth); return { out: this.read(p, x.length), clicks: k }; });
  }
  timeStretch(x: Float32Array, outLen: number, win = 1024): Float32Array {
    const yp = this.alloc(outLen);
    try { return this.withBuffers([x], ([p]) => { if (this.x.ib_time_stretch(p, x.length, yp, outLen, win) < 0) throw new Error('time-stretch failed'); return this.read(yp, outLen); }); } finally { this.free(yp); }
  }
  pitchShift(x: Float32Array, semitones: number, win = 1024): Float32Array {
    const yp = this.alloc(x.length);
    try { return this.withBuffers([x], ([p]) => { if (this.x.ib_pitch_shift(p, x.length, yp, semitones, win) < 0) throw new Error('pitch shift failed'); return this.read(yp, x.length); }); } finally { this.free(yp); }
  }
  spectrogram(x: Float32Array, fftSize = 1024, maxFrames = 600): { data: Float32Array; frames: number; bins: number } {
    const bins = fftSize / 2; const op = this.alloc(maxFrames * bins);
    try { return this.withBuffers([x], ([p]) => { const f = this.x.ib_spectrogram(p, x.length, fftSize, Math.max(1, Math.floor((x.length - fftSize) / maxFrames)), op, maxFrames); return { data: this.read(op, f * bins), frames: f, bins }; }); } finally { this.free(op); }
  }
  matchEq(x: Float32Array, ref: Float32Array, rate: number, maxDb = 12): { out: Float32Array; curveDb: Float32Array } {
    const cp = this.alloc(2049);
    try {
      return this.withBuffers([x, ref], ([p, r]) => {
        if (this.x.ib_match_eq(p, x.length, r, ref.length, rate, maxDb, cp) < 0) throw new Error('Match EQ needs ≥ 4096 samples of take and reference');
        return { out: this.read(p, x.length), curveDb: this.read(cp, 2049) };
      });
    } finally { this.free(cp); }
  }
  dereverb(x: Float32Array, rate: number, rt60 = 0.8, reductionDb = 12): Float32Array {
    return this.withBuffers([x], ([p]) => { if (this.x.ib_dereverb(p, x.length, rate, rt60, reductionDb) < 0) throw new Error('Clip too short for dereverb'); return this.read(p, x.length); });
  }
  fxDefaults(): number[] { const p = this.alloc(FX_COUNT); try { this.x.ib_fx_defaults(p); return Array.from(this.read(p, FX_COUNT)); } finally { this.free(p); } }
  createEngine(rate: number, block = 128): IbEngine { return new IbEngine(this, rate, block); }
}

/** Handle to one native Engine instance. */
export class IbEngine {
  readonly ptr: number;
  private outL = 0; private outR = 0; private outCap = 0;
  private meterPtr = 0;
  constructor(public w: IbWasm, public rate: number, public block: number) {
    this.ptr = w.x.ib_engine_create(rate, block);
    if (!this.ptr) throw new Error('engine create failed');
    this.meterPtr = w.alloc(w.x.ib_max_tracks() * 4 + 4 + 4);
  }
  destroy() { const x = this.w.x; x.ib_engine_destroy(this.ptr); if (this.outL) { x.ib_free(this.outL); x.ib_free(this.outR); } x.ib_free(this.meterPtr); }
  /** Copy PCM into an engine-owned buffer; returns buffer id. */
  loadBuffer(chs: Float32Array[]): number {
    const x = this.w.x;
    const id = x.ib_engine_buffer_alloc(this.ptr, chs[0].length, chs.length > 1 ? 2 : 1);
    if (id < 0) throw new Error('Engine buffer allocation failed (out of memory or too many buffers)');
    this.w.write(x.ib_engine_buffer_ptr(this.ptr, id, 0), chs[0]);
    if (chs.length > 1) this.w.write(x.ib_engine_buffer_ptr(this.ptr, id, 1), chs[1]);
    return id;
  }
  freeBuffer(id: number) { this.w.x.ib_engine_buffer_free(this.ptr, id); }
  clearClips() { this.w.x.ib_engine_clear_clips(this.ptr); }
  setTrack(t: number, gainDb: number, pan: number, mute: boolean, solo: boolean, phase: boolean) { this.w.x.ib_engine_set_track(this.ptr, t, gainDb, pan, +mute, +solo, +phase); }
  addClip(t: number, buf: number, start: number, src: number, len: number, gainDb: number, fadeIn: number, fadeOut: number, muted: boolean) {
    return this.w.x.ib_engine_add_clip(this.ptr, t, buf, start, src, len, gainDb, fadeIn, fadeOut, +muted);
  }
  setFx(track: number, params: number[]) {
    const p = this.w.x.ib_engine_fx_params(this.ptr, track);
    this.w.write(p, Float32Array.from(params.slice(0, FX_COUNT)));
    this.w.x.ib_engine_fx_commit(this.ptr, track);
  }
  setAutomation(track: number, pts: { pos: number; db: number }[]) {
    const x = this.w.x;
    if (!pts.length) { x.ib_engine_set_automation(this.ptr, track, 0, 0, 0); return; }
    const pp = x.ib_malloc(pts.length * 8), dp = x.ib_malloc(pts.length * 4);
    try {
      new Float64Array(x.memory.buffer, pp, pts.length).set(pts.map(p => p.pos));
      new Float32Array(x.memory.buffer, dp, pts.length).set(pts.map(p => p.db));
      if (x.ib_engine_set_automation(this.ptr, track, pp, dp, pts.length) !== 0) throw new Error('Invalid automation (points must be sorted)');
    } finally { x.ib_free(pp); x.ib_free(dp); }
  }
  setPanAutomation(track: number, pts: { pos: number; pan: number }[]) {
    const x = this.w.x;
    if (!pts.length) { x.ib_engine_set_pan_automation(this.ptr, track, 0, 0, 0); return; }
    const pp = x.ib_malloc(pts.length * 8), vp = x.ib_malloc(pts.length * 4);
    try {
      new Float64Array(x.memory.buffer, pp, pts.length).set(pts.map(p => p.pos));
      new Float32Array(x.memory.buffer, vp, pts.length).set(pts.map(p => p.pan));
      if (x.ib_engine_set_pan_automation(this.ptr, track, pp, vp, pts.length) !== 0) throw new Error('Invalid pan automation (points must be sorted)');
    } finally { x.ib_free(pp); x.ib_free(vp); }
  }
  setSends(track: number, aDb: number, bDb: number) { this.w.x.ib_engine_set_sends(this.ptr, track, aDb, bDb); }
  setBusGain(bus: number, db: number) { this.w.x.ib_engine_set_bus_gain(this.ptr, bus, db); }
  getFx(track: number): number[] { return Array.from(this.w.read(this.w.x.ib_engine_fx_params(this.ptr, track), FX_COUNT)); }
  responseDb(track: number, f: number) { return this.w.x.ib_engine_fx_response_db(this.ptr, track, f); }
  setMasterGain(db: number) { this.w.x.ib_engine_set_master_gain(this.ptr, db); }
  resetFx() { this.w.x.ib_engine_fx_reset(this.ptr); }
  private ensureOut(n: number) {
    if (n <= this.outCap) return;
    const x = this.w.x;
    if (this.outL) { x.ib_free(this.outL); x.ib_free(this.outR); }
    this.outL = this.w.alloc(n); this.outR = this.w.alloc(n); this.outCap = n;
  }
  /** Render into provided arrays (no allocation on the JS side when reused). */
  renderInto(pos: number, L: Float32Array, R: Float32Array) {
    const n = L.length;
    this.ensureOut(n);
    this.w.x.ib_engine_render(this.ptr, pos, n, this.outL, this.outR);
    const m = this.w.f32;
    L.set(m.subarray(this.outL >> 2, (this.outL >> 2) + n));
    R.set(m.subarray(this.outR >> 2, (this.outR >> 2) + n));
  }
  render(pos: number, frames: number, chunk = 65536, onProgress?: (f: number) => void): [Float32Array, Float32Array] {
    const L = new Float32Array(frames), R = new Float32Array(frames);
    for (let o = 0; o < frames; o += chunk) {
      const n = Math.min(chunk, frames - o);
      this.renderInto(pos + o, L.subarray(o, o + n), R.subarray(o, o + n));
      onProgress?.((o + n) / frames);
    }
    return [L, R];
  }
  meters(): Float32Array {
    const n = this.w.x.ib_engine_meters(this.ptr, this.meterPtr);
    return this.w.read(this.meterPtr, n);
  }
}
