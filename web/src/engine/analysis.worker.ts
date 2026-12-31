import { resampleTo } from '../core/resample';
import { SileroVad, OrtLike } from '../core/silero';
import { detectSpeech, VadRegion } from '../core/vad';
import { voiceFeatures, clusterSpeakers } from '../core/autoanalysis';
import { IbWasm } from './wasm';
import { demux, isMp4 } from '../core/demux';
import { keyframeSceneCuts, decodeAudio16k, hasWebCodecs, Stop, keyframeThumbs } from '../core/mediadecode';
import { detectSceneCuts } from '../core/autoanalysis';
import { separateBackground, SP_RATE, SpleeterStream } from '../core/spleeter';
import { audioStream, StreamResampler } from '../core/mediadecode';
import { Muxer, ArrayBufferTarget } from 'mp4-muxer';

export interface AnalysisResult { type: 'result'; regions: VadRegion[]; labels: number[]; k: number; silhouette: number; engine: 'silero' | 'energy'; engineNote?: string; ms: number; workers: number; stageMs: Record<string, number> }

let paused = false, cancelled = false;
const stop: Stop = { get cancelled() { return cancelled; }, get paused() { return paused; } } as Stop;
const post = (m: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);
const waitIfPaused = async () => { while (paused && !cancelled) await new Promise(r => setTimeout(r, 100)); return cancelled; };
const progress = (stage: string, f: number) => post({ type: 'progress', stage, f });

async function loadSilero(modelUrl: string, ortPath: string): Promise<SileroVad> {
  const ort = await import('onnxruntime-web/wasm');
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = ortPath;
  const model = new Uint8Array(await (await fetch(modelUrl)).arrayBuffer());
  return SileroVad.create(ort as unknown as OrtLike, model);
}

async function cachedModel(urls: string[], onProgress?: (f: number) => void): Promise<Uint8Array> {
  const cache = typeof caches !== 'undefined' ? await caches.open('inkbeat-models').catch(() => null) : null;
  let lastErr = '';
  for (const url of urls) {
    if (url.startsWith('app:')) { try { const r = await fetch(url); if (r.ok) { const b = new Uint8Array(await r.arrayBuffer()); onProgress?.(1); return b; } lastErr = `${url}: HTTP ${r.status}`; } catch (e) { lastErr = String(e); } continue; }
    const hit = await cache?.match(url);
    if (hit) { onProgress?.(1); return new Uint8Array(await hit.arrayBuffer()); }
    try {
      const r = await fetch(url);
      if (!r.ok || !r.body) { lastErr = `${url}: HTTP ${r.status}`; continue; }
      const total = Number(r.headers.get('content-length')) || 0;
      const reader = r.body.getReader(); const parts: Uint8Array[] = []; let got = 0;
      for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; if (total) onProgress?.(got / total); }
      const bytes = new Uint8Array(got); let o = 0; for (const p of parts) { bytes.set(p, o); o += p.length; }
      await cache?.put(url, new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } })).catch(() => {});
      return bytes;
    } catch (e) { lastErr = `${url}: ${(e as Error).message}`; }
  }
  throw new Error(`model download failed (${lastErr})`);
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
  } else if (m.type === 'separate') {
    const rate = m.rate as number;
    const w = await IbWasm.fromBytes(await (await fetch(m.wasmUrl as string)).arrayBuffer());
    const ort = await import('onnxruntime-web/wasm');
    ort.env.wasm.numThreads = 1; ort.env.wasm.wasmPaths = m.ortPath as string;
    const urls = m.models as { vocals: string[]; accompaniment: string[] };
    progress('Downloading the voice separation model (once)', 0);
    const [vb, ab] = [await cachedModel(urls.vocals, f => progress('Downloading the voice separation model (once)', f * 0.5)), await cachedModel(urls.accompaniment, f => progress('Downloading the voice separation model (once)', 0.5 + f * 0.5))];
    const opts = { executionProviders: ['wasm'] };
    const models = { vocals: await ort.InferenceSession.create(vb, opts), accompaniment: await ort.InferenceSession.create(ab, opts) };
    progress('Separating voices from the background', 0);
    const L = w.resampleTo(m.L as Float32Array, rate, SP_RATE), R = w.resampleTo(m.R as Float32Array, rate, SP_RATE);
    const [bl, br] = await separateBackground(ort as unknown as OrtLike, models as never, L, R, f => progress('Separating voices from the background', f), waitIfPaused);
    if (cancelled) return post({ type: 'cancelled' });
    const outL = w.resampleTo(bl, SP_RATE, rate), outR = w.resampleTo(br, SP_RATE, rate);
    post({ type: 'separated', L: outL, R: outR }, [outL.buffer, outR.buffer]);
  } else if (m.type === 'separateLong') {
    const blob = m.blob as Blob;
    if (!hasWebCodecs() || !(await isMp4(blob))) throw new Error('This file type cannot be processed in parts here (MP4/MOV needed).');
    const d = await demux(blob);
    if (!d.audio) throw new Error('The video has no sound track');
    const w = await IbWasm.fromBytes(await (await fetch(m.wasmUrl as string)).arrayBuffer());
    const ort = await import('onnxruntime-web/wasm');
    ort.env.wasm.numThreads = 1; ort.env.wasm.wasmPaths = m.ortPath as string;
    const urls = m.models as { vocals: string[]; accompaniment: string[] };
    const dl = 'Downloading the voice separation model (once)';
    const vb = await cachedModel(urls.vocals, f => progress(dl, f * 0.5)), ab = await cachedModel(urls.accompaniment, f => progress(dl, 0.5 + f * 0.5));
    const opts = { executionProviders: ['wasm'] };
    const models = { vocals: await ort.InferenceSession.create(vb, opts), accompaniment: await ort.InferenceSession.create(ab, opts) };
    const OUT = 48000;
    let codec: 'aac' | 'opus' = 'aac', cfg: AudioEncoderConfig = { codec: 'mp4a.40.2', sampleRate: OUT, numberOfChannels: 2, bitrate: 160000 };
    if (!(await AudioEncoder.isConfigSupported(cfg).catch(() => ({ supported: false }))).supported) { codec = 'opus'; cfg = { codec: 'opus', sampleRate: OUT, numberOfChannels: 2, bitrate: 160000 }; }
    const target = new ArrayBufferTarget();
    const mux = new Muxer({ target, audio: { codec, numberOfChannels: 2, sampleRate: OUT }, fastStart: 'in-memory', firstTimestampBehavior: 'offset' });
    let encErr: Error | null = null, outSamples = 0;
    const enc = new AudioEncoder({ output: (c, meta) => mux.addAudioChunk(c, meta), error: e => { encErr = e as Error; } });
    enc.configure(cfg);
    const up = [new StreamResampler(w, SP_RATE, OUT), new StreamResampler(w, SP_RATE, OUT)];
    const encodeReady = (final: boolean) => {
      if (final) up.forEach(r => r.end());
      while (up[0].available() >= (final ? 1 : 4800)) {
        const k = Math.min(final ? up[0].available() : 4800, up[0].available(), up[1].available());
        if (k <= 0) break;
        const l = up[0].read(k), r = up[1].read(k), data = new Float32Array(k * 2); data.set(l, 0); data.set(r, k);
        const a = new AudioData({ format: 'f32-planar', sampleRate: OUT, numberOfFrames: k, numberOfChannels: 2, timestamp: Math.round(outSamples / OUT * 1e6), data });
        enc.encode(a); a.close(); outSamples += k;
      }
    };
    const st = new SpleeterStream(ort as unknown as OrtLike, models as never, (l, r) => { up[0].push(l); up[1].push(r); encodeReady(false); });
    const src = audioStream(blob, d.audio, w, SP_RATE);
    const total = Math.ceil((d.audio.duration || d.duration) * SP_RATE), block = SP_RATE * 10;
    const sep = 'Separating voices from the background';
    progress(sep, 0);
    for (let done = 0; done < total; done += block) {
      if (await waitIfPaused()) { src.close(); enc.close(); return post({ type: 'cancelled' }); }
      if (encErr) throw encErr;
      const [l, r] = await src.read(Math.min(block, total - done));
      await st.push(l, r);
      while (enc.encodeQueueSize > 32) await new Promise(res => setTimeout(res, 5));
      progress(sep, (done + block) / total);
    }
    await st.finish(); encodeReady(true); src.close();
    await enc.flush(); enc.close();
    if (encErr) throw encErr;
    mux.finalize();
    const out = new Blob([target.buffer], { type: 'audio/mp4' });
    post({ type: 'separatedFile', blob: out, codec, seconds: outSamples / OUT });
  } else if (m.type === 'separateRange') {
    const blob = m.blob as Blob;
    const d = await demux(blob);
    if (!d.audio) throw new Error('The video has no sound track');
    const w = await IbWasm.fromBytes(await (await fetch(m.wasmUrl as string)).arrayBuffer());
    const ort = await import('onnxruntime-web/wasm');
    ort.env.wasm.numThreads = 1; ort.env.wasm.wasmPaths = m.ortPath as string;
    const urls = m.models as { vocals: string[]; accompaniment: string[] };
    const dl = 'Downloading the voice separation model (once)';
    const vb = await cachedModel(urls.vocals, f => progress(dl, f * 0.5)), ab = await cachedModel(urls.accompaniment, f => progress(dl, 0.5 + f * 0.5));
    const opts = { executionProviders: ['wasm'] };
    const models = { vocals: await ort.InferenceSession.create(vb, opts), accompaniment: await ort.InferenceSession.create(ab, opts) };
    const OUT = 48000;
    const codec = m.codec as 'aac' | 'opus';
    const cfg: AudioEncoderConfig = codec === 'aac' ? { codec: 'mp4a.40.2', sampleRate: OUT, numberOfChannels: 2, bitrate: 160000 } : { codec: 'opus', sampleRate: OUT, numberOfChannels: 2, bitrate: 160000 };
    const from = m.from as number, to = m.to as number, base = m.base as number, end = m.end as number;
    const chunks: { data: ArrayBuffer; ts: number; dur: number; key: boolean }[] = [];
    let meta: EncodedAudioChunkMetadata | undefined, encErr: Error | null = null, outSamples = 0;
    const half = (m.frame as number) / OUT * 5e5;
    const enc = new AudioEncoder({
      output: (c, md) => {
        if (md?.decoderConfig && !meta) meta = { decoderConfig: { ...md.decoderConfig, description: md.decoderConfig.description ? new Uint8Array(md.decoderConfig.description as ArrayBuffer).slice().buffer : undefined } };
        if (c.timestamp + half < from * 1e6 || c.timestamp + half >= to * 1e6) return;
        const b = new ArrayBuffer(c.byteLength); c.copyTo(b); chunks.push({ data: b, ts: c.timestamp, dur: c.duration ?? 0, key: c.type === 'key' });
      },
      error: e => { encErr = e as Error; },
    });
    enc.configure(cfg);
    const up = [new StreamResampler(w, SP_RATE, OUT), new StreamResampler(w, SP_RATE, OUT)];
    const encodeReady = (final: boolean) => {
      if (final) up.forEach(r => r.end());
      while (up[0].available() >= (final ? 1 : 4800)) {
        const k = Math.min(final ? up[0].available() : 4800, up[0].available(), up[1].available());
        if (k <= 0) break;
        const l = up[0].read(k), r = up[1].read(k), data = new Float32Array(k * 2); data.set(l, 0); data.set(r, k);
        const a = new AudioData({ format: 'f32-planar', sampleRate: OUT, numberOfFrames: k, numberOfChannels: 2, timestamp: Math.round((base + outSamples / OUT) * 1e6), data });
        enc.encode(a); a.close(); outSamples += k;
      }
    };
    const st = new SpleeterStream(ort as unknown as OrtLike, models as never, (l, r) => { up[0].push(l); up[1].push(r); encodeReady(false); });
    const src = audioStream(blob, d.audio, w, SP_RATE, base);
    const total = Math.ceil((end - base) * SP_RATE), block = SP_RATE * 10;
    const sep = 'Separating voices from the background';
    progress(sep, 0);
    for (let done = 0; done < total; done += block) {
      if (await waitIfPaused()) { src.close(); enc.close(); return post({ type: 'cancelled' }); }
      if (encErr) throw encErr;
      const [l, r] = await src.read(Math.min(block, total - done));
      await st.push(l, r);
      while (enc.encodeQueueSize > 32) await new Promise(res => setTimeout(res, 5));
      progress(sep, Math.min(1, (done + block) / total));
    }
    await st.finish(); encodeReady(true); src.close();
    await enc.flush(); enc.close();
    if (encErr) throw encErr;
    post({ type: 'separatedRange', chunks, meta, codec }, chunks.map(c => c.data));
  } else if (m.type === 'thumbs') {
    const blob = m.blob as Blob;
    if (!hasWebCodecs() || typeof OffscreenCanvas === 'undefined' || !(await isMp4(blob))) return post({ type: 'thumbs', items: [] });
    const d = await demux(blob);
    post({ type: 'thumbs', items: d.video ? await keyframeThumbs(blob, d.video, m.times as number[]) : [] });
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
