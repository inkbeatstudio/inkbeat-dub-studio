// Background analysis worker: speech detection (Silero VAD v5 via
// onnxruntime-web, single-threaded to keep CPU load low; energy VAD fallback),
// voice features and speaker clustering. The UI thread never blocks.
import { resampleTo } from '../core/resample';
import { SileroVad, regionsFromProbabilities, OrtLike } from '../core/silero';
import { detectSpeech, VadRegion } from '../core/vad';
import { voiceFeatures, clusterSpeakers } from '../core/autoanalysis';

export interface AnalysisRequest { type: 'run'; pcm: Float32Array; rate: number; engine: 'auto' | 'silero' | 'energy'; speakers: number | 'auto' | 'off'; modelUrl: string; ortPath: string }
export interface AnalysisResult { type: 'result'; regions: VadRegion[]; labels: number[]; k: number; silhouette: number; engine: 'silero' | 'energy'; engineNote?: string; ms: number }

let paused = false, cancelled = false;
const post = (m: unknown) => (self as unknown as Worker).postMessage(m);
const waitIfPaused = async () => { while (paused && !cancelled) await new Promise(r => setTimeout(r, 100)); return cancelled; };

async function loadSilero(modelUrl: string, ortPath: string): Promise<SileroVad> {
  const ort = await import('onnxruntime-web/wasm');
  ort.env.wasm.numThreads = 1;          // low CPU load; no SharedArrayBuffer/COOP needed
  ort.env.wasm.wasmPaths = ortPath;
  const model = new Uint8Array(await (await fetch(modelUrl)).arrayBuffer());
  return SileroVad.create(ort as unknown as OrtLike, model);
}

async function run(req: AnalysisRequest) {
  const t0 = performance.now();
  cancelled = false; paused = false;
  post({ type: 'progress', stage: 'Resampling', f: 0 });
  const x16 = resampleTo(req.pcm, req.rate, 16000);
  let regions: VadRegion[] = []; let engine: 'silero' | 'energy' = 'energy'; let engineNote: string | undefined;
  if (req.engine !== 'energy') {
    try {
      const vad = await loadSilero(req.modelUrl, req.ortPath);
      const probs = await vad.probabilities(x16, f => post({ type: 'progress', stage: 'Speech detection (Silero VAD)', f }), waitIfPaused);
      if (cancelled) return post({ type: 'cancelled' });
      regions = regionsFromProbabilities(probs, req.rate);
      engine = 'silero';
    } catch (e) {
      engineNote = `Silero unavailable (${(e as Error).message}); energy VAD used`;
      if (req.engine === 'silero') throw e;
    }
  }
  if (engine === 'energy') { post({ type: 'progress', stage: 'Speech detection (energy)', f: 0.5 }); regions = detectSpeech(req.pcm, req.rate); }
  let labels: number[] = regions.map(() => -1), k = 0, silhouette = 0;
  if (req.speakers !== 'off' && regions.length) {
    const feats = [];
    for (const [i, reg] of regions.entries()) {
      if (await waitIfPaused()) return post({ type: 'cancelled' });
      const a = Math.floor(reg.start / req.rate * 16000), b = Math.floor(reg.end / req.rate * 16000);
      const mid = (a + b) / 2, half = Math.min((b - a) / 2, 0.75 * 16000);
      feats.push(voiceFeatures(x16.subarray(Math.max(0, Math.round(mid - half)), Math.round(mid + half)), 16000));
      if (i % 4 === 0) post({ type: 'progress', stage: 'Voice features', f: i / regions.length });
    }
    const c = clusterSpeakers(feats, typeof req.speakers === 'number' ? req.speakers : 0);
    labels = c.labels; k = c.k; silhouette = c.silhouette;
  }
  post({ type: 'result', regions, labels, k, silhouette, engine, engineNote, ms: performance.now() - t0 } satisfies AnalysisResult);
}

self.onmessage = (ev: MessageEvent) => {
  const m = ev.data;
  if (m.type === 'run') run(m).catch(e => post({ type: 'error', message: String((e as Error)?.message ?? e) }));
  else if (m.type === 'pause') paused = true;
  else if (m.type === 'resume') paused = false;
  else if (m.type === 'cancel') cancelled = true;
};
