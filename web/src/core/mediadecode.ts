// Fast media analysis with WebCodecs (hardware decoders where available), usable in workers:
//  - scene cuts from keyframes only (each keyframe decodes on its own), refined inside a GOP
//    only where a change was found;
//  - streaming audio decode to 16 kHz mono for speech analysis, with bounded memory.
import { DemuxTrack, DemuxSample, readSamples } from './demux';
import type { IbWasm } from '../engine/wasm';

export const hasWebCodecs = () => typeof VideoDecoder !== 'undefined' && typeof AudioDecoder !== 'undefined' && typeof EncodedVideoChunk !== 'undefined';
export interface Stop { cancelled: boolean; paused?: boolean }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function gate(stop?: Stop) { while (stop?.paused && !stop.cancelled) await sleep(150); return !!stop?.cancelled; }

// ---------- video ----------
const SIG_W = 8, SIG_H = 4;
type Canvas2D = OffscreenCanvasRenderingContext2D;
function signer() {
  const c = new OffscreenCanvas(SIG_W, SIG_H);
  const g = c.getContext('2d', { willReadFrequently: true }) as Canvas2D;
  return (frame: VideoFrame) => {
    g.drawImage(frame, 0, 0, SIG_W, SIG_H);
    const d = g.getImageData(0, 0, SIG_W, SIG_H).data;
    const s = new Float32Array(SIG_W * SIG_H * 3);
    for (let k = 0, j = 0; k < d.length; k += 4) { s[j++] = d[k] / 255; s[j++] = d[k + 1] / 255; s[j++] = d[k + 2] / 255; }
    return s;
  };
}

export async function videoConfig(t: DemuxTrack): Promise<VideoDecoderConfig | null> {
  const cfg: VideoDecoderConfig = { codec: t.codec, codedWidth: t.width, codedHeight: t.height, description: t.description, hardwareAcceleration: 'prefer-hardware', optimizeForLatency: true };
  try {
    if ((await VideoDecoder.isConfigSupported(cfg)).supported) return cfg;
    const sw = { ...cfg, hardwareAcceleration: 'no-preference' as const };
    if ((await VideoDecoder.isConfigSupported(sw)).supported) return sw;
  } catch { /* unsupported codec string */ }
  return null;
}

/** Decode the given samples (decode order) and return frame signatures in presentation order. */
async function decodeSignatures(blob: Blob, t: DemuxTrack, cfg: VideoDecoderConfig, samples: DemuxSample[], onDone?: (n: number) => void, stop?: Stop): Promise<{ sigs: Float32Array[]; times: number[] }> {
  const sign = signer();
  const got: { t: number; s: Float32Array }[] = [];
  let error: Error | null = null;
  const dec = new VideoDecoder({ output: f => { got.push({ t: f.timestamp / 1e6, s: sign(f) }); f.close(); onDone?.(got.length); }, error: e => { error = e as Error; } });
  dec.configure(cfg);
  for await (const { s, data } of readSamples(blob, samples)) {
    if (await gate(stop)) break;
    while (dec.decodeQueueSize > 6) await sleep(2);
    if (error) throw error;
    dec.decode(new EncodedVideoChunk({ type: s.key ? 'key' : 'delta', timestamp: Math.round(s.time * 1e6), duration: Math.round(s.dur * 1e6), data }));
  }
  if (!stop?.cancelled) await dec.flush();
  dec.close();
  if (error) throw error;
  got.sort((a, b) => a.t - b.t);
  return { sigs: got.map(g => g.s), times: got.map(g => g.t) };
}

export const sigDiff = (a: Float32Array, b: Float32Array) => { let d = 0; for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]); return d / a.length; };

/** Scene cuts (seconds). `detect` turns a signature sequence into cut times (same detector as the
 *  playback scan). Candidate changes between two keyframes are refined by decoding that GOP. */
export async function keyframeSceneCuts(blob: Blob, t: DemuxTrack, detect: (sigs: Float32Array[], times: number[]) => number[], onProgress?: (f: number) => void, stop?: Stop): Promise<number[] | null> {
  const cfg = await videoConfig(t);
  if (!cfg) return null;
  const keys = t.samples.filter(s => s.key);
  if (keys.length < 2) return [];
  const pass1 = await decodeSignatures(blob, t, cfg, keys, n => onProgress?.(0.7 * n / keys.length), stop);
  if (stop?.cancelled) return [];
  const coarse = detect(pass1.sigs, pass1.times);
  const keyTimes = pass1.times;
  const medianGap = [...keyTimes.slice(1).map((x, i) => x - keyTimes[i])].sort((a, b) => a - b)[Math.floor((keyTimes.length - 1) / 2)] || 1;
  const cuts: number[] = [];
  for (const [ci, c] of coarse.entries()) {
    if (await gate(stop)) break;
    const k = keyTimes.findIndex(x => x >= c - 1e-3);
    if (k <= 0) { cuts.push(c); continue; }
    const gap = keyTimes[k] - keyTimes[k - 1];
    // Encoders put an extra keyframe at a scene change: a short, irregular GOP ending at the change.
    if (gap < 0.8 * medianGap) { cuts.push(keyTimes[k]); continue; }
    // Otherwise decode that GOP (from the earlier keyframe to the later one) and find the exact frame.
    const i0 = t.samples.indexOf(keys[k - 1]), i1 = t.samples.indexOf(keys[k]);
    const g = await decodeSignatures(blob, t, cfg, t.samples.slice(i0, i1 + 1), undefined, stop);
    let best = -1, at = keyTimes[k];
    for (let i = 1; i < g.sigs.length; i++) { const d = sigDiff(g.sigs[i - 1], g.sigs[i]); if (d > best) { best = d; at = g.times[i]; } }
    cuts.push(at);
    onProgress?.(0.7 + 0.3 * (ci + 1) / coarse.length);
  }
  onProgress?.(1);
  return cuts;
}

// ---------- audio ----------
/** Streaming resampler on top of the C++ sinc kernel: memory stays at a few seconds of audio. */
export class StreamResampler {
  private pend = new Float32Array(0); private inBase = 0; private g = 0; private parts: Float32Array[] = []; private total = 0;
  private queue: Float32Array[] = []; private queued = 0;
  private readonly ratio: number;
  constructor(private w: IbWasm, private from: number, private to = 16000) { this.ratio = from / to; }
  /** Cheap: chunks are only collected; one concatenation per ~10 s of audio. */
  push(x: Float32Array) {
    this.queue.push(x); this.queued += x.length;
    if (this.queued > this.from * 10) this.run(false);
  }
  private gather() {
    if (!this.queue.length) return;
    const n = new Float32Array(this.pend.length + this.queued); n.set(this.pend);
    let o = this.pend.length; for (const q of this.queue) { n.set(q, o); o += q.length; }
    this.pend = n; this.queue = []; this.queued = 0;
  }
  private run(final: boolean) {
    this.gather();
    const avail = this.inBase + this.pend.length;
    const gEnd = final ? Math.floor(avail / this.ratio + 1e-9) : Math.floor((avail - 40) / this.ratio);
    if (gEnd <= this.g) return;
    const y = this.w.resampleWindow(this.pend, this.from, this.to, this.g * this.ratio - this.inBase, gEnd - this.g);
    this.parts.push(y); this.total += y.length; this.g += y.length;
    const keepFrom = Math.max(0, Math.floor(this.g * this.ratio) - 64 - this.inBase);
    this.pend = this.pend.slice(keepFrom); this.inBase += keepFrom;
  }
  finish(): Float32Array {
    this.run(true);
    const out = new Float32Array(this.total - this.readPos); let o = 0;
    for (const [i, p] of this.parts.entries()) { const from = i === 0 ? this.partOff : 0; out.set(p.subarray(from), o); o += p.length - from; }
    return out;
  }
  // incremental reading (export): parts are consumed from the front
  private readPos = 0; private partOff = 0;
  /** Samples resampled and not read yet. */
  available() { return this.total - this.readPos; }
  /** Flush the tail at the end of the input (then everything is available). */
  end() { this.run(true); }
  /** Read up to n samples (fewer only at the very end). */
  read(n: number): Float32Array {
    const out = new Float32Array(Math.min(n, this.available())); let o = 0;
    while (o < out.length) {
      const p = this.parts[0], k = Math.min(p.length - this.partOff, out.length - o);
      out.set(p.subarray(this.partOff, this.partOff + k), o); o += k; this.partOff += k;
      if (this.partOff >= p.length) { this.parts.shift(); this.partOff = 0; }
    }
    this.readPos += out.length;
    return out;
  }
}

/** Streaming stereo decode of an audio track at `rate`, read block by block (bounded memory). */
export function audioStream(blob: Blob, t: DemuxTrack, w: IbWasm, rate: number) {
  const cfg: AudioDecoderConfig = { codec: t.codec, sampleRate: t.sampleRate ?? 48000, numberOfChannels: t.channels ?? 2, description: t.description };
  const rs = [new StreamResampler(w, cfg.sampleRate, rate), new StreamResampler(w, cfg.sampleRate, rate)];
  let error: Error | null = null, ended = false, wake: (() => void) | null = null;
  const poke = () => { if (wake) { const f = wake; wake = null; f(); } };
  const dec = new AudioDecoder({
    output: a => {
      const n = a.numberOfFrames, ch = a.numberOfChannels, tmp = new Float32Array(n);
      for (let c = 0; c < 2; c++) { a.copyTo(tmp, { planeIndex: Math.min(c, ch - 1), format: 'f32-planar' }); rs[c].push(tmp.slice()); }
      a.close(); poke();
    },
    error: e => { error = e as Error; poke(); },
  });
  dec.configure(cfg);
  const it = readSamples(blob, t.samples);
  /** Feed the decoder until at least `need` output samples are ready (or the input ends). */
  const fill = async (need: number) => {
    while (!ended && rs[0].available() < need) {
      if (error) throw error;
      if (dec.decodeQueueSize > 64) { await new Promise<void>(r => { wake = r; setTimeout(r, 30); }); continue; }
      const nx = await it.next();
      if (nx.done) { await dec.flush(); rs.forEach(r => r.end()); ended = true; break; }
      dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(nx.value.s.time * 1e6), duration: Math.round(nx.value.s.dur * 1e6), data: nx.value.data }));
    }
  };
  return {
    /** Next n samples per channel (zero-padded after the end of the audio). */
    async read(n: number): Promise<[Float32Array, Float32Array]> {
      await fill(n);
      const out: [Float32Array, Float32Array] = [new Float32Array(n), new Float32Array(n)];
      out[0].set(rs[0].read(n)); out[1].set(rs[1].read(n));
      return out;
    },
    close() { try { dec.close(); } catch { /* already closed */ } },
  };
}

/** Decode the audio track to 16 kHz mono (for speech analysis), streaming. */
export async function decodeAudio16k(blob: Blob, t: DemuxTrack, w: IbWasm, onProgress?: (f: number) => void, stop?: Stop): Promise<Float32Array | null> {
  const cfg: AudioDecoderConfig = { codec: t.codec, sampleRate: t.sampleRate ?? 48000, numberOfChannels: t.channels ?? 2, description: t.description };
  try { if (!(await AudioDecoder.isConfigSupported(cfg)).supported) return null; } catch { return null; }
  const rs = new StreamResampler(w, cfg.sampleRate);
  let error: Error | null = null, done = 0, wake: (() => void) | null = null;
  const dec = new AudioDecoder({
    output: a => {
      if (wake) { const f = wake; wake = null; f(); }
      const n = a.numberOfFrames, ch = a.numberOfChannels, mono = new Float32Array(n), tmp = new Float32Array(n);
      for (let c = 0; c < ch; c++) { a.copyTo(tmp, { planeIndex: c, format: 'f32-planar' }); for (let i = 0; i < n; i++) mono[i] += tmp[i] / ch; }
      a.close(); rs.push(mono);
    },
    error: e => { error = e as Error; },
  });
  dec.configure(cfg);
  const total = t.samples.length;
  for await (const { s, data } of readSamples(blob, t.samples)) {
    if (await gate(stop)) break;
    // Back-pressure without timers: wait for the decoder to produce output.
    while (dec.decodeQueueSize > 256 && !error) await new Promise<void>(r => { wake = r; setTimeout(r, 50); });
    if (error) throw error;
    dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(s.time * 1e6), duration: Math.round(s.dur * 1e6), data }));
    if (++done % 500 === 0) onProgress?.(done / total);
  }
  if (!stop?.cancelled) await dec.flush();
  dec.close();
  if (error) throw error;
  onProgress?.(1);
  return rs.finish();
}

/** Small JPEG thumbnails at (the keyframe nearest before) each time. One decode per distinct keyframe. */
export async function keyframeThumbs(blob: Blob, t: DemuxTrack, times: number[], w = 96, h = 54): Promise<{ time: number; jpeg: Blob }[]> {
  const cfg = await videoConfig(t);
  if (!cfg) return [];
  const keys = t.samples.filter(s => s.key).sort((a, b) => a.time - b.time);
  if (!keys.length) return [];
  const pick = (x: number) => { let lo = 0, hi = keys.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (keys[m].time <= x + 1e-3) lo = m; else hi = m - 1; } return lo; };
  const want = [...new Set(times.map(pick))].sort((a, b) => a - b);
  const c = new OffscreenCanvas(w, h), g = c.getContext('2d') as OffscreenCanvasRenderingContext2D;
  const jpegs = new Map<number, Blob>(), pending: Promise<void>[] = [];
  let error: Error | null = null;
  const dec = new VideoDecoder({
    output: f => { const ts = Math.round(f.timestamp); g.drawImage(f, 0, 0, w, h); f.close(); pending.push(c.convertToBlob({ type: 'image/jpeg', quality: 0.6 }).then(b => { jpegs.set(ts, b); })); },
    error: e => { error = e as Error; },
  });
  dec.configure(cfg);
  for await (const { s, data } of readSamples(blob, want.map(i => keys[i]))) {
    if (error) break;
    while (dec.decodeQueueSize > 4) await sleep(2);
    dec.decode(new EncodedVideoChunk({ type: 'key', timestamp: Math.round(s.time * 1e6), data }));
  }
  await dec.flush().catch(() => {}); dec.close();
  await Promise.all(pending);
  return times.map(x => ({ time: x, jpeg: jpegs.get(Math.round(keys[pick(x)].time * 1e6)) })).filter((r): r is { time: number; jpeg: Blob } => !!r.jpeg);
}
