// Silero VAD v5 (ONNX, ~2.3 MB) inference over an injected onnxruntime module,
// so the same code runs in the analysis worker (onnxruntime-web) and in tests.
// Model I/O: input [1, 64+512] float32 @16 kHz (64-sample context + 512-sample
// frame), state [2,1,128], sr int64 -> output [1,1] speech probability, stateN.
import type { VadRegion } from './vad';

export const SILERO_RATE = 16000;
export const SILERO_FRAME = 512;   // 32 ms
const CONTEXT = 64;

// Minimal structural types of the onnxruntime API we use.
export interface OrtLike {
  Tensor: new (type: string, data: Float32Array | BigInt64Array, dims: number[]) => unknown;
  InferenceSession: { create(model: Uint8Array | ArrayBuffer | string, opts?: unknown): Promise<OrtSession> };
}
export interface OrtSession { run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array | number[] }>> }

export class SileroVad {
  private constructor(private ort: OrtLike, private session: OrtSession) {}
  static async create(ort: OrtLike, model: Uint8Array | ArrayBuffer): Promise<SileroVad> {
    const session = await ort.InferenceSession.create(model instanceof Uint8Array ? model : new Uint8Array(model), { executionProviders: ['wasm'] });
    return new SileroVad(ort, session);
  }
  /** Speech probability per 32 ms frame. `shouldStop` allows cooperative cancel/pause.
   *  `warmFrames` leading frames only prime the recurrent state and are dropped from the output,
   *  so audio split into chunks (one per worker) gives the same result as one long pass. */
  async probabilities(x16k: Float32Array, onProgress?: (f: number) => void, shouldStop?: () => Promise<boolean> | boolean, warmFrames = 0): Promise<Float32Array> {
    const frames = Math.floor(x16k.length / SILERO_FRAME);
    const all = new Float32Array(frames);
    const out = all;
    let state = new this.ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
    const sr = new this.ort.Tensor('int64', BigInt64Array.from([BigInt(SILERO_RATE)]), [1]);
    let ctx = new Float32Array(CONTEXT);
    const buf = new Float32Array(CONTEXT + SILERO_FRAME);
    for (let f = 0; f < frames; f++) {
      const frame = x16k.subarray(f * SILERO_FRAME, (f + 1) * SILERO_FRAME);
      buf.set(ctx, 0); buf.set(frame, CONTEXT);
      ctx = frame.slice(SILERO_FRAME - CONTEXT);
      const res = await this.session.run({ input: new this.ort.Tensor('float32', buf.slice(), [1, CONTEXT + SILERO_FRAME]), state, sr });
      out[f] = Number(res.output.data[0]);
      state = res.stateN as unknown as typeof state;
      if (f % 64 === 0) { onProgress?.(f / frames); if (shouldStop && (await shouldStop())) break; }
    }
    return warmFrames > 0 ? out.slice(Math.min(warmFrames, frames)) : out;
  }
}

export interface ProbOptions { onThreshold: number; offThreshold: number; minSpeechMs: number; minSilenceMs: number; padMs: number }
export const DEFAULT_PROB: ProbOptions = { onThreshold: 0.5, offThreshold: 0.35, minSpeechMs: 250, minSilenceMs: 300, padMs: 60 };

/** Hysteresis segmentation of frame probabilities into regions (samples at `rate`). */
export function regionsFromProbabilities(p: Float32Array, rate: number, o: Partial<ProbOptions> = {}): VadRegion[] {
  const opt = { ...DEFAULT_PROB, ...o };
  const fs = (SILERO_FRAME / SILERO_RATE);                 // seconds per frame
  const raw: [number, number][] = [];
  let on = -1;
  for (let i = 0; i <= p.length; i++) {
    const v = i < p.length ? p[i] : 0;
    if (on < 0 && v >= opt.onThreshold) on = i;
    else if (on >= 0 && v < opt.offThreshold) { raw.push([on, i]); on = -1; }
  }
  const minSil = opt.minSilenceMs / 1000 / fs, minSp = opt.minSpeechMs / 1000 / fs;
  const merged: [number, number][] = [];
  for (const r of raw) { const l = merged[merged.length - 1]; if (l && r[0] - l[1] < minSil) l[1] = r[1]; else merged.push([...r]); }
  const pad = Math.round((opt.padMs / 1000) * rate), total = Math.round(p.length * fs * rate);
  return merged.filter(r => r[1] - r[0] >= minSp).map(([a, b]) => {
    let s = 0; for (let i = a; i < b; i++) s += p[i];
    const mean = s / (b - a);
    return { start: Math.max(0, Math.round(a * fs * rate) - pad), end: Math.min(total, Math.round(b * fs * rate) + pad), confidence: mean, meanDb: 0 };
  });
}
