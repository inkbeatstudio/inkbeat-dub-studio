import type { AnalysisResult } from '../engine/analysis.worker';
import { regionsFromProbabilities, SILERO_FRAME } from '../core/silero';
import type { VadRegion } from '../core/vad';
import { analysisWorkers, classify } from './device';
import { planRanges, separationWorkers, TimeRange } from '../core/parallel';

export type { AnalysisResult };
export interface AnalysisJob { promise: Promise<AnalysisResult>; pause(): void; resume(): void; cancel(): void; workers: () => number }

const WARM_FRAMES = Math.round(2 * 16000 / SILERO_FRAME);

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
    const copy = pcm.slice();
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
      for (const t of tasks.splice(1)) t.kill();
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

export interface WorkerJob<T> { promise: Promise<T>; pause(): void; resume(): void; cancel(): void }
function single<T>(msg: Record<string, unknown>, want: string, pick: (m: Record<string, unknown>) => T, onProgress?: (stage: string, f: number) => void): WorkerJob<T> {
  const t = new Task();
  let rej: (e: Error) => void = () => {};
  const promise = new Promise<T>((resolve, reject) => { rej = reject; t.run<Record<string, unknown>>(msg, [], (s, f) => onProgress?.(s, f), want).then(m => resolve(pick(m)), reject); })
    .finally(() => t.kill());
  return { promise, pause: () => t.post({ type: 'pause' }), resume: () => t.post({ type: 'resume' }), cancel: () => { t.post({ type: 'cancel' }); setTimeout(() => rej(new DOMException('Analysis cancelled', 'AbortError')), 1500); } };
}
export const startSceneScan = (blob: Blob, onProgress?: (stage: string, f: number) => void) =>
  single<number[] | null>({ type: 'scenes', blob }, 'scenes', m => m.cuts as number[] | null, onProgress);
export const startAudioDecode = (blob: Blob, onProgress?: (stage: string, f: number) => void) =>
  single<Float32Array | null>({ type: 'decode16k', blob, wasmUrl: new URL('ib_engine.wasm', location.href).href }, 'decoded', m => m.x16 as Float32Array | null, onProgress);

const desktopHost = () => (typeof window !== 'undefined' ? (window as unknown as { inkbeatDesktop?: { modelHost?: string } }).inkbeatDesktop?.modelHost : undefined);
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

export const startThumbs = (blob: Blob, times: number[]) =>
  single<{ time: number; jpeg: Blob }[]>({ type: 'thumbs', blob, times }, 'thumbs', m => m.items as { time: number; jpeg: Blob }[]);

export const startSeparationLong = (blob: Blob, onProgress?: (stage: string, f: number) => void) =>
  single<{ blob: Blob; codec: string; seconds: number }>({ type: 'separateLong', blob, wasmUrl: new URL('ib_engine.wasm', location.href).href, ortPath: new URL('ort/', location.href).href, models: modelUrls() }, 'separatedFile', m => ({ blob: m.blob as Blob, codec: m.codec as string, seconds: m.seconds as number }), onProgress);

type Chunk = { data: ArrayBuffer; ts: number; dur: number; key: boolean };

function multi<R>(ranges: TimeRange[], make: (r: TimeRange) => [Record<string, unknown>, Transferable[]], want: string, onProgress?: (stage: string, f: number) => void) {
  const tasks: Task[] = [];
  const fr = ranges.map(() => 0);
  const share = ranges.map(r => (Math.min(r.to, r.end) - r.from) || 1);
  const total = share.reduce((a, b) => a + b, 0);
  let cancelled = false, rej: (e: Error) => void = () => {};
  const one = (i: number, onSeparating?: () => void) => {
    const t = new Task(); tasks.push(t); if (cancelled) t.post({ type: 'cancel' });
    const [msg, tr] = make(ranges[i]);
    return t.run<Record<string, unknown>>(msg, tr, (s, f) => {
      if (/^Separating/.test(s)) { onSeparating?.(); onSeparating = undefined; fr[i] = f; onProgress?.(s, fr.reduce((a, x, k) => a + x * share[k], 0) / total); }
      else if (i === 0) onProgress?.(s, f);
    }, want) as Promise<R>;
  };
  const inner = (async () => {
    let ready: () => void = () => {};
    const separating = new Promise<void>(r => { ready = r; });
    const p0 = one(0, () => ready());
    await Promise.race([separating, p0]);
    return Promise.all([p0, ...ranges.slice(1).map((_, k) => one(k + 1))]);
  })();
  const promise = new Promise<R[]>((resolve, reject) => {
    rej = reject;
    inner.then(resolve, reject);
  }).finally(() => tasks.forEach(t => t.kill()));
  return {
    promise,
    pause: () => tasks.forEach(t => t.post({ type: 'pause' })),
    resume: () => tasks.forEach(t => t.post({ type: 'resume' })),
    cancel: () => { cancelled = true; tasks.forEach(t => t.post({ type: 'cancel' })); setTimeout(() => rej(new DOMException('Analysis cancelled', 'AbortError')), 1500); },
  };
}

async function deviceForSeparation(durationSec: number) {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent);
  return separationWorkers({ cores: nav.hardwareConcurrency || 2, memoryGb: nav.deviceMemory, mobile, durationSec });
}

export async function separationCodec(): Promise<'aac' | 'opus'> {
  const ok = await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 }).then(r => !!r.supported).catch(() => false);
  return ok ? 'aac' : 'opus';
}

export async function startSeparationParallel(blob: Blob, durationSec: number, onProgress?: (stage: string, f: number) => void, workers?: number) {
  const n = workers ?? await deviceForSeparation(durationSec);
  if (n <= 1 || typeof AudioEncoder === 'undefined') return { ...startSeparationLong(blob, onProgress), workers: 1 };
  const codec = await separationCodec();
  const frame = codec === 'aac' ? 1024 : 960;
  const ranges = planRanges(durationSec, n, frame, 48000);
  const common = { blob, codec, frame, wasmUrl: new URL('ib_engine.wasm', location.href).href, ortPath: new URL('ort/', location.href).href, models: modelUrls() };
  const job = multi<{ chunks: Chunk[]; meta?: EncodedAudioChunkMetadata }>(ranges, r => [{ type: 'separateRange', ...common, base: r.base, from: r.from, to: Number.isFinite(r.to) ? r.to : 1e9, end: r.end }, []], 'separatedRange', onProgress);
  const promise = job.promise.then(async parts => {
    const { Muxer, ArrayBufferTarget } = await import('mp4-muxer');
    const target = new ArrayBufferTarget();
    const mux = new Muxer({ target, audio: { codec, numberOfChannels: 2, sampleRate: 48000 }, fastStart: 'in-memory', firstTimestampBehavior: 'offset' });
    const meta = parts.find(p => p.meta)?.meta;
    let last = -1, seconds = 0, first = true;
    for (const p of parts) for (const c of p.chunks) {
      if (c.ts <= last) continue;
      mux.addAudioChunkRaw(new Uint8Array(c.data), c.key ? 'key' : 'delta', c.ts, c.dur, first ? meta : undefined);
      first = false; last = c.ts; seconds = (c.ts + c.dur) / 1e6;
    }
    mux.finalize();
    return { blob: new Blob([target.buffer], { type: 'audio/mp4' }), codec, seconds };
  });
  return { promise, pause: job.pause, resume: job.resume, cancel: job.cancel, workers: n };
}

export async function startSeparationParallelPcm(L: Float32Array, R: Float32Array, rate: number, onProgress?: (stage: string, f: number) => void, workers?: number) {
  const dur = L.length / rate;
  const n = workers ?? await deviceForSeparation(dur);
  if (n <= 1) return { ...startSeparation(L, R, rate, onProgress), workers: 1 };
  const ranges = planRanges(dur, n, 1, rate);
  const base = new URL('.', location.href).href;
  const idx = (s: number) => Math.min(L.length, Math.round(s * rate));
  const job = multi<{ L: Float32Array; R: Float32Array }>(ranges, r => {
    const l = L.slice(idx(r.base), idx(r.end)), rr = R.slice(idx(r.base), idx(r.end));
    return [{ type: 'separate', L: l, R: rr, rate, wasmUrl: base + 'ib_engine.wasm', ortPath: base + 'ort/', models: modelUrls() }, [l.buffer, rr.buffer]];
  }, 'separated', onProgress);
  const promise = job.promise.then(parts => {
    const oL = new Float32Array(L.length), oR = new Float32Array(R.length);
    parts.forEach((p, i) => {
      const r = ranges[i], a = idx(r.from), b = Number.isFinite(r.to) ? idx(r.to) : L.length, off = a - idx(r.base);
      oL.set(p.L.subarray(off, off + (b - a)), a); oR.set(p.R.subarray(off, off + (b - a)), a);
    });
    return [oL, oR] as [Float32Array, Float32Array];
  });
  return { promise, pause: job.pause, resume: job.resume, cancel: job.cancel, workers: n };
}
