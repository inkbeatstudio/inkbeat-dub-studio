// Main-thread coordinator for background analysis.
//  1. one worker resamples to 16 kHz (C++/wasm);
//  2. N workers run Silero VAD on separate chunks at the same time (N from cores and device tier),
//     each chunk starting 2 s early so the recurrent model state is warmed up exactly as in one pass;
//  3. one worker computes voice features and clusters speakers.
import type { AnalysisResult } from '../engine/analysis.worker';
import { regionsFromProbabilities, SILERO_FRAME } from '../core/silero';
import type { VadRegion } from '../core/vad';
import { analysisWorkers, classify } from './device';

export type { AnalysisResult };
export interface AnalysisJob { promise: Promise<AnalysisResult>; pause(): void; resume(): void; cancel(): void; workers: () => number }

const WARM_FRAMES = Math.round(2 * 16000 / SILERO_FRAME);   // 2 s of state warm-up per chunk

/** Frame ranges [f0, f1) for n parallel chunks. With audio, each boundary moves to the quietest
 *  frame within ±radius frames, so chunks meet in a pause and speech decisions are not affected. */
export function splitFrames(frames: number, n: number, x16?: Float32Array, radius = 150): [number, number][] {
  const cuts = [0];
  for (let i = 1; i < n; i++) {
    let c = Math.floor(frames * i / n);
    if (x16) {
      let best = Infinity, at = c;
      for (let f = Math.max(cuts[cuts.length - 1] + 1, c - radius); f < Math.min(frames - 1, c + radius); f++) {
        let e = 0; const o = f * SILERO_FRAME;
        for (let k = 0; k < SILERO_FRAME; k += 4) e += x16[o + k] * x16[o + k];
        if (e < best) { best = e; at = f; }
      }
      c = at;
    }
    cuts.push(c);
  }
  cuts.push(frames);
  const out: [number, number][] = [];
  for (let i = 0; i < cuts.length - 1; i++) if (cuts[i + 1] > cuts[i]) out.push([cuts[i], cuts[i + 1]]);
  return out;
}

class Task {
  readonly w = new Worker('analysis-worker.js', { type: 'module' });
  run<T>(msg: Record<string, unknown>, transfer: Transferable[], onProgress: (stage: string, f: number) => void, want: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.w.onmessage = ev => {
        const m = ev.data;
        if (m.type === 'progress') onProgress(m.stage, m.f);
        else if (m.type === want) resolve(m as T);
        else if (m.type === 'cancelled') reject(new DOMException('Analysis cancelled', 'AbortError'));
        else if (m.type === 'error') reject(new Error(m.message));
      };
      this.w.onerror = e => reject(new Error(e.message || 'analysis worker failed'));
      this.w.postMessage(msg, transfer);
    });
  }
  post(m: unknown) { this.w.postMessage(m); }
  kill() { this.w.terminate(); }
}

export function startAnalysis(pcm: Float32Array, rate: number, opts: { engine: 'auto' | 'silero' | 'energy'; speakers: number | 'auto' | 'off'; maxWorkers?: number }, onProgress?: (stage: string, f: number) => void): AnalysisJob {
  const base = new URL('.', location.href).href;
  const tasks: Task[] = [];
  let cancelled = false, rejectOuter: (e: Error) => void = () => {};
  const spawn = () => { const t = new Task(); tasks.push(t); if (cancelled) t.post({ type: 'cancel' }); return t; };
  const report = (stage: string, f: number) => { if (!cancelled) onProgress?.(stage, f); };
  const stageMs: Record<string, number> = {};
  const timed = async <T,>(name: string, p: Promise<T>) => { const t = performance.now(); try { return await p; } finally { stageMs[name] = Math.round(performance.now() - t); } };

  const promise = (async (): Promise<AnalysisResult> => {
    const t0 = performance.now();
    const main = spawn();
    const copy = pcm.slice();   // the engine keeps its PCM; the worker gets a transferable copy
    const { x16 } = await timed('resample', main.run<{ x16: Float32Array }>({ type: 'prepare', pcm: copy, rate, wasmUrl: base + 'ib_engine.wasm' }, [copy.buffer], report, 'prepared'));
    const seconds = x16.length / 16000;
    const nav = navigator as Navigator & { deviceMemory?: number };
    const cores = nav.hardwareConcurrency || 2;
    const tier = classify({ memoryGb: nav.deviceMemory, cores, mobile: /Android|iPhone|iPad|Mobile/i.test(nav.userAgent) }).tier;
    let n = Math.min(opts.maxWorkers ?? 99, analysisWorkers(seconds, cores, tier));

    let regions16: VadRegion[] = [], engine: 'silero' | 'energy' = 'energy', engineNote: string | undefined;
    if (opts.engine !== 'energy') {
      try {
        const frames = Math.floor(x16.length / SILERO_FRAME);
        const ranges = splitFrames(frames, n, x16); n = ranges.length;
        const done = new Array(ranges.length).fill(0);
        const parts = await timed('vad', Promise.all(ranges.map(([f0, f1], i) => {
          const t = i === 0 ? main : spawn();
          const w0 = Math.max(0, f0 - WARM_FRAMES);
          const chunk = x16.slice(w0 * SILERO_FRAME, f1 * SILERO_FRAME);
          return t.run<{ probs: Float32Array }>({ type: 'vad', x16: chunk, warmFrames: f0 - w0, modelUrl: base + 'models/silero_vad_v5.onnx', ortPath: base + 'ort/' }, [chunk.buffer],
            (stage, f) => { done[i] = f * (f1 - f0); report(n > 1 ? `${stage} ×${n}` : stage, done.reduce((a, b) => a + b, 0) / frames); }, 'probs');
        })));
        const probs = new Float32Array(frames);
        let o = 0; for (const p of parts) { probs.set(p.probs.subarray(0, frames - o), o); o += p.probs.length; }
        regions16 = regionsFromProbabilities(probs, 16000);
        engine = 'silero';
      } catch (e) {
        if ((e as Error).name === 'AbortError' || opts.engine === 'silero') throw e;
        engineNote = `Silero unavailable (${(e as Error).message}); energy VAD used`;
      }
      for (const t of tasks.splice(1)) t.kill();   // keep only the main worker
    }
    if (engine === 'energy') regions16 = (await main.run<{ regions: VadRegion[] }>({ type: 'energy', x16 }, [], report, 'regions16')).regions;

    let labels = regions16.map(() => -1), k = 0, silhouette = 0;
    if (opts.speakers !== 'off' && regions16.length) {
      const c = await timed('voices', main.run<{ labels: number[]; k: number; silhouette: number }>({ type: 'features', x16, regions16, speakers: opts.speakers }, [x16.buffer], report, 'clustered'));
      labels = c.labels; k = c.k; silhouette = c.silhouette;
    }
    const scale = rate / 16000;
    const regions = regions16.map(r => ({ ...r, start: Math.round(r.start * scale), end: Math.round(r.end * scale) }));
    return { type: 'result', regions, labels, k, silhouette, engine, engineNote, ms: performance.now() - t0, workers: n, stageMs };
  })();
  const guarded = new Promise<AnalysisResult>((resolve, reject) => { rejectOuter = reject; promise.then(resolve, reject); })
    .finally(() => { for (const t of tasks) t.kill(); });
  return {
    promise: guarded,
    pause: () => tasks.forEach(t => t.post({ type: 'pause' })),
    resume: () => tasks.forEach(t => t.post({ type: 'resume' })),
    cancel: () => { cancelled = true; tasks.forEach(t => t.post({ type: 'cancel' })); setTimeout(() => rejectOuter(new DOMException('Analysis cancelled', 'AbortError')), 1500); },
    workers: () => tasks.length,
  };
}

/** A single background job on its own worker (scene scan or long-audio decode) with pause/cancel. */
export interface WorkerJob<T> { promise: Promise<T>; pause(): void; resume(): void; cancel(): void }
function single<T>(msg: Record<string, unknown>, want: string, pick: (m: Record<string, unknown>) => T, onProgress?: (stage: string, f: number) => void): WorkerJob<T> {
  const t = new Task();
  let rej: (e: Error) => void = () => {};
  const promise = new Promise<T>((resolve, reject) => { rej = reject; t.run<Record<string, unknown>>(msg, [], (s, f) => onProgress?.(s, f), want).then(m => resolve(pick(m)), reject); })
    .finally(() => t.kill());
  return { promise, pause: () => t.post({ type: 'pause' }), resume: () => t.post({ type: 'resume' }), cancel: () => { t.post({ type: 'cancel' }); setTimeout(() => rej(new DOMException('Analysis cancelled', 'AbortError')), 1500); } };
}
/** Scene cuts from keyframes (WebCodecs). Resolves null when this file/browser needs the playback scan. */
export const startSceneScan = (blob: Blob, onProgress?: (stage: string, f: number) => void) =>
  single<number[] | null>({ type: 'scenes', blob }, 'scenes', m => m.cuts as number[] | null, onProgress);
/** Streaming decode of a (long) video's audio to 16 kHz mono. Resolves null if not possible here. */
export const startAudioDecode = (blob: Blob, onProgress?: (stage: string, f: number) => void) =>
  single<Float32Array | null>({ type: 'decode16k', blob, wasmUrl: new URL('ib_engine.wasm', location.href).href }, 'decoded', m => m.x16 as Float32Array | null, onProgress);

/** Spleeter 2-stems ONNX (sherpa-onnx export). Mirrors are tried in order; the files are cached after the first download. */
const desktopHost = () => (typeof window !== 'undefined' ? (window as unknown as { inkbeatDesktop?: { modelHost?: string } }).inkbeatDesktop?.modelHost : undefined);
/** In the desktop app the files are fetched through the app and kept in <install folder>/models. */
export function modelUrls(): { vocals: string[]; accompaniment: string[] } {
  const h = desktopHost();
  if (!h) return SEPARATION_MODELS;
  const map = (u: string) => u.replace('https://huggingface.co/', h);
  return { vocals: SEPARATION_MODELS.vocals.map(map), accompaniment: SEPARATION_MODELS.accompaniment.map(map) };
}
export const SEPARATION_MODELS = {
  vocals: ['https://huggingface.co/csukuangfj/sherpa-onnx-spleeter-2stems-int8/resolve/main/vocals.int8.onnx', 'https://huggingface.co/csukuangfj/sherpa-onnx-spleeter-2stems/resolve/main/vocals.onnx'],
  accompaniment: ['https://huggingface.co/csukuangfj/sherpa-onnx-spleeter-2stems-int8/resolve/main/accompaniment.int8.onnx', 'https://huggingface.co/csukuangfj/sherpa-onnx-spleeter-2stems/resolve/main/accompaniment.onnx'],
};
/** Background (voices removed) of a stereo signal, in a worker. */
export function startSeparation(L: Float32Array, R: Float32Array, rate: number, onProgress?: (stage: string, f: number) => void) {
  const base = new URL('.', location.href).href;
  const l = L.slice(), r = R.slice();
  const t = new Task();
  let rej: (e: Error) => void = () => {};
  const promise = new Promise<[Float32Array, Float32Array]>((resolve, reject) => {
    rej = reject;
    t.run<{ L: Float32Array; R: Float32Array }>({ type: 'separate', L: l, R: r, rate, wasmUrl: base + 'ib_engine.wasm', ortPath: base + 'ort/', models: modelUrls() }, [l.buffer, r.buffer], (s, f) => onProgress?.(s, f), 'separated').then(m => resolve([m.L, m.R]), reject);
  }).finally(() => t.kill());
  return { promise, pause: () => t.post({ type: 'pause' }), resume: () => t.post({ type: 'resume' }), cancel: () => { t.post({ type: 'cancel' }); setTimeout(() => rej(new DOMException('Analysis cancelled', 'AbortError')), 1500); } };
}

/** Keyframe thumbnails (JPEG blobs) for the given times in seconds. */
export const startThumbs = (blob: Blob, times: number[]) =>
  single<{ time: number; jpeg: Blob }[]>({ type: 'thumbs', blob, times }, 'thumbs', m => m.items as { time: number; jpeg: Blob }[]);

/** Background without voices of a long film, processed in parts; returns a compressed audio file (M4A). */
export const startSeparationLong = (blob: Blob, onProgress?: (stage: string, f: number) => void) =>
  single<{ blob: Blob; codec: string; seconds: number }>({ type: 'separateLong', blob, wasmUrl: new URL('ib_engine.wasm', location.href).href, ortPath: new URL('ort/', location.href).href, models: modelUrls() }, 'separatedFile', m => ({ blob: m.blob as Blob, codec: m.codec as string, seconds: m.seconds as number }), onProgress);
