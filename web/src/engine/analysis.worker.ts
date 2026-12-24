// Background analysis worker. One worker resamples (C++/wasm), N workers run Silero VAD v5 on
// separate chunks in parallel (onnxruntime-web, one thread each), then one worker extracts voice
// features and clusters speakers. The UI thread never blocks. Message protocol:
//   prepare {pcm, rate, wasmUrl}               -> prepared {x16}
//   vad {x16, warmFrames, modelUrl, ortPath}    -> probs {probs}
//   energy {x16}                                -> regions16 {regions}
//   features {x16, regions16, speakers}         -> clustered {labels, k, silhouette}
//   scenes {blob}                               -> scenes {cuts | null}   (null: use the playback scan)
//   decode16k {blob, wasmUrl}                   -> decoded {x16 | null}   (streaming WebCodecs decode)
import { resampleTo } from '../core/resample';
import { SileroVad, OrtLike } from '../core/silero';
import { detectSpeech, VadRegion } from '../core/vad';
import { voiceFeatures, clusterSpeakers } from '../core/autoanalysis';
import { IbWasm } from './wasm';
import { demux, isMp4 } from '../core/demux';
import { keyframeSceneCuts, decodeAudio16k, hasWebCodecs, Stop } from '../core/mediadecode';
import { detectSceneCuts } from '../core/autoanalysis';

export interface AnalysisResult { type: 'result'; regions: VadRegion[]; labels: number[]; k: number; silhouette: number; engine: 'silero' | 'energy'; engineNote?: string; ms: number; workers: number; stageMs: Record<string, number> }

let paused = false, cancelled = false;
const stop: Stop = { get cancelled() { return cancelled; }, get paused() { return paused; } } as Stop;
const post = (m: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);
const waitIfPaused = async () => { while (paused && !cancelled) await new Promise(r => setTimeout(r, 100)); return cancelled; };
const progress = (stage: string, f: number) => post({ type: 'progress', stage, f });

async function loadSilero(modelUrl: string, ortPath: string): Promise<SileroVad> {
  const ort = await import('onnxruntime-web/wasm');
  ort.env.wasm.numThreads = 1;          // parallelism comes from several workers, not threads
  ort.env.wasm.wasmPaths = ortPath;
  const model = new Uint8Array(await (await fetch(modelUrl)).arrayBuffer());
  return SileroVad.create(ort as unknown as OrtLike, model);
}

async function resample(pcm: Float32Array, rate: number, wasmUrl: string): Promise<{ x16: Float32Array; native: boolean }> {
  try {
    const w = await IbWasm.fromBytes(await (await fetch(wasmUrl)).arrayBuffer());
    return { x16: w.resampleTo(pcm, rate, 16000, f => progress('Resampling', f)), native: true };
  } catch { return { x16: resampleTo(pcm, rate, 16000), native: false }; }
}

async function handle(m: { type: string; [k: string]: unknown }) {
  cancelled = false;
  if (m.type === 'prepare') {
    progress('Resampling', 0);
    const { x16, native } = await resample(m.pcm as Float32Array, m.rate as number, m.wasmUrl as string);
    post({ type: 'prepared', x16, native }, [x16.buffer]);
  } else if (m.type === 'vad') {
    const vad = await loadSilero(m.modelUrl as string, m.ortPath as string);
    const probs = await vad.probabilities(m.x16 as Float32Array, f => progress('Speech detection (Silero VAD)', f), waitIfPaused, m.warmFrames as number);
    if (cancelled) return post({ type: 'cancelled' });
    post({ type: 'probs', probs }, [probs.buffer]);
  } else if (m.type === 'energy') {
    progress('Speech detection (energy)', 0.5);
    post({ type: 'regions16', regions: detectSpeech(m.x16 as Float32Array, 16000) });
  } else if (m.type === 'scenes') {
    const blob = m.blob as Blob;
    if (!hasWebCodecs() || typeof OffscreenCanvas === 'undefined' || !(await isMp4(blob))) return post({ type: 'scenes', cuts: null, why: 'no WebCodecs/MP4' });
    const d = await demux(blob);
    if (!d.video) return post({ type: 'scenes', cuts: [], why: 'no video track' });
    const cuts = await keyframeSceneCuts(blob, d.video, detectSceneCuts, f => progress('Scanning video', f), stop);
    if (cancelled) return post({ type: 'cancelled' });
    post({ type: 'scenes', cuts, keyframes: d.video.samples.filter(x => x.key).length });
  } else if (m.type === 'decode16k') {
    const blob = m.blob as Blob;
    if (!hasWebCodecs() || !(await isMp4(blob))) return post({ type: 'decoded', x16: null });
    const d = await demux(blob);
    if (!d.audio) return post({ type: 'decoded', x16: null, why: 'no audio track' });
    progress('Decoding audio', 0);
    const w = await IbWasm.fromBytes(await (await fetch(m.wasmUrl as string)).arrayBuffer());
    const x16 = await decodeAudio16k(blob, d.audio, w, f => progress('Decoding audio', f), stop);
    if (cancelled) return post({ type: 'cancelled' });
    post({ type: 'decoded', x16 }, x16 ? [x16.buffer] : []);
  } else if (m.type === 'features') {
    const x16 = m.x16 as Float32Array, regions = m.regions16 as VadRegion[], speakers = m.speakers as number | 'auto';
    const feats = [];
    for (const [i, reg] of regions.entries()) {
      if (await waitIfPaused()) return post({ type: 'cancelled' });
      const mid = (reg.start + reg.end) / 2, half = Math.min((reg.end - reg.start) / 2, 0.75 * 16000);
      feats.push(voiceFeatures(x16.subarray(Math.max(0, Math.round(mid - half)), Math.round(mid + half)), 16000));
      if (i % 4 === 0) progress('Voice features', i / regions.length);
    }
    const c = clusterSpeakers(feats, typeof speakers === 'number' ? speakers : 0);
    post({ type: 'clustered', labels: c.labels, k: c.k, silhouette: c.silhouette });
  }
}

self.onmessage = (ev: MessageEvent) => {
  const m = ev.data;
  if (m.type === 'pause') paused = true;
  else if (m.type === 'resume') paused = false;
  else if (m.type === 'cancel') cancelled = true;
  else handle(m).catch(e => post({ type: 'error', message: String((e as Error)?.message ?? e) }));
};
