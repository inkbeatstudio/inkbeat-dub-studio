// Main-thread client for the background analysis worker.
import type { AnalysisResult } from '../engine/analysis.worker';

export interface AnalysisJob { promise: Promise<AnalysisResult>; pause(): void; resume(): void; cancel(): void }

export function startAnalysis(pcm: Float32Array, rate: number, opts: { engine: 'auto' | 'silero' | 'energy'; speakers: number | 'auto' | 'off' }, onProgress?: (stage: string, f: number) => void): AnalysisJob {
  const w = new Worker('analysis-worker.js', { type: 'module' });
  const base = new URL('.', location.href).href;
  let done = false;
  let rejectFn: (e: Error) => void = () => {};
  const promise = new Promise<AnalysisResult>((resolve, reject) => {
    rejectFn = reject;
    w.onmessage = ev => {
      const m = ev.data;
      if (m.type === 'progress') onProgress?.(m.stage, m.f);
      else if (m.type === 'result') { done = true; w.terminate(); resolve(m); }
      else if (m.type === 'cancelled') { done = true; w.terminate(); reject(new DOMException('Analysis cancelled', 'AbortError')); }
      else if (m.type === 'error') { done = true; w.terminate(); reject(new Error(m.message)); }
    };
    w.onerror = e => { if (!done) { done = true; w.terminate(); reject(new Error(e.message || 'analysis worker failed')); } };
  });
  const copy = pcm.slice();  // transfer a copy; the engine keeps its PCM
  w.postMessage({ type: 'run', pcm: copy, rate, engine: opts.engine, speakers: opts.speakers, modelUrl: base + 'models/silero_vad_v5.onnx', ortPath: base + 'ort/' }, [copy.buffer]);
  return {
    promise,
    pause: () => w.postMessage({ type: 'pause' }),
    resume: () => w.postMessage({ type: 'resume' }),
    cancel: () => { w.postMessage({ type: 'cancel' }); setTimeout(() => { if (!done) { done = true; w.terminate(); rejectFn(new DOMException('Analysis cancelled', 'AbortError')); } }, 1500); },
  };
}
