// Video export.
//  Fast path (no burned-in subtitles, MP4/MOV source with H.264/HEVC/VP9/AV1): the original video
//  stream is copied sample by sample (no re-encoding, no quality loss) and only the new mix is
//  encoded; big outputs stream straight to a file on disk. Minutes instead of hours for a film.
//  Slow path (burned-in subtitles, other containers): frame-by-frame re-encode with WebCodecs.
//  Every output is verified by parsing it again.
import { Muxer, ArrayBufferTarget, FileSystemWritableFileStreamTarget } from 'mp4-muxer';
import { store, runtime, getVideoUrl, getMediaBlob } from './store';
import { demux, isMp4, readSamples } from '../core/demux';
import { audioStream } from '../core/mediadecode';
import { LoudnessMeter, normalisationPlan, StreamNormaliser } from '../core/loudness';
import { LOUDNESS_PROFILES } from '../core/qc';
import type { LoudnessReport } from './exporter';
import { renderBlocks } from '../engine/render';
import { byId, cueText } from '../core/model';
import { FPS, fpsValue } from '../core/time';
import { renderProject } from '../engine/render';
import { inspectMp4, Mp4Info } from '../core/mp4inspect';

export interface VideoExportResult { loudness?: LoudnessReport; mode: 'copy' | 'reencode'; savedAs?: string; bytes: Uint8Array; info: Mp4Info; videoCodec: string; audioCodec: string; frames: number; ms: number; checks: string[]; verified: boolean }

export function videoExportSupported(): string | null {
  if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') return 'WebCodecs (VideoEncoder/AudioEncoder) is not available in this browser — use Chrome or Edge.';
  return null;
}

async function pickVideoCodec(w: number, h: number, fps: number): Promise<{ cfg: VideoEncoderConfig; mux: 'avc' | 'vp9' }> {
  const bitrate = Math.min(12e6, Math.max(1.5e6, w * h * fps * 0.12));
  const cands: [string, 'avc' | 'vp9'][] = [['avc1.640028', 'avc'], ['avc1.4D4028', 'avc'], ['avc1.42E028', 'avc'], ['avc1.42001f', 'avc'], ['vp09.00.40.08', 'vp9']];
  for (const [codec, mux] of cands) {
    const cfg: VideoEncoderConfig = { codec, width: w, height: h, bitrate, framerate: fps, ...(mux === 'avc' ? { avc: { format: 'avc' } } : {}) } as VideoEncoderConfig;
    try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return { cfg, mux }; } catch { /* next */ }
  }
  throw new Error('No supported video encoder (H.264/VP9) in this browser');
}
async function pickAudioCodec(rate: number): Promise<{ cfg: AudioEncoderConfig; mux: 'aac' | 'opus' }> {
  for (const [codec, mux] of [['mp4a.40.2', 'aac'], ['opus', 'opus']] as const) {
    const cfg: AudioEncoderConfig = { codec, sampleRate: rate, numberOfChannels: 2, bitrate: 192000 };
    try { if ((await AudioEncoder.isConfigSupported(cfg)).supported) return { cfg, mux }; } catch { /* next */ }
  }
  throw new Error('No supported audio encoder (AAC/Opus)');
}

function seekTo(v: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((res, rej) => {
    const done = () => { v.removeEventListener('seeked', done); v.removeEventListener('error', fail); res(); };
    const fail = () => { v.removeEventListener('seeked', done); rej(new Error('video seek failed')); };
    v.addEventListener('seeked', done); v.addEventListener('error', fail);
    v.currentTime = t;
  });
}

type ExportOpts = { burn: 'none' | 'cues' | 'subtitles'; onProgress?: (f: number, label: string) => void; signal?: AbortSignal; fileName?: string; forceReencode?: boolean };

const MUX_CODEC = (c: string): 'avc' | 'hevc' | 'vp9' | 'av1' | null =>
  /^avc[13]/.test(c) ? 'avc' : /^(hvc1|hev1)/.test(c) ? 'hevc' : /^vp09/.test(c) ? 'vp9' : /^av01/.test(c) ? 'av1' : null;

/** Outputs above this size are written to disk while muxing instead of being built in memory. */
const DISK_THRESHOLD = 700 << 20;

export async function exportVideo(opts: ExportOpts): Promise<VideoExportResult> {
  const unsupported = videoExportSupported(); if (unsupported) throw new Error(unsupported);
  if (opts.burn === 'none' && !opts.forceReencode) {
    const r = await exportCopy(opts).catch(e => { if ((e as Error).name === 'AbortError') throw e; console.warn('fast export not possible, re-encoding:', e); return null; });
    if (r) return r;
  }
  return exportReencode(opts);
}

async function exportCopy(opts: ExportOpts): Promise<VideoExportResult | null> {
  const p = store.state.project; const w = runtime.wasm;
  if (!p || !w || !p.video) throw new Error('Project has no video reference');
  const blob = await getMediaBlob(p.video.mediaId);
  if (!blob || !(await isMp4(blob))) return null;
  // Ask where to save first (the browser only allows the file picker right after the click).
  const pick = (window as unknown as { showSaveFilePicker?: (o: unknown) => Promise<FileSystemFileHandle> }).showSaveFilePicker;
  let handle: FileSystemFileHandle | undefined;
  if (blob.size > DISK_THRESHOLD) {
    if (!pick) throw new Error('This video is too large to build in memory here; use the desktop app or Chrome/Edge (they can write straight to disk).');
    handle = await pick({ suggestedName: opts.fileName ?? 'dub.mp4', types: [{ description: 'MP4 video', accept: { 'video/mp4': ['.mp4'] } }] });
  }
  const t0 = performance.now();
  opts.onProgress?.(0, 'Reading video');
  const d = await demux(blob);
  const vt = d.video; if (!vt) return null;
  const mc = MUX_CODEC(vt.codec); if (!mc || !vt.width || !vt.height) return null;
  const ac = await pickAudioCodec(p.sampleRate);
  const durSec = vt.duration || d.duration;
  const stream = handle ? await (handle as unknown as { createWritable(): Promise<FileSystemWritableFileStream> }).createWritable() : null;
  const target = stream ? new FileSystemWritableFileStreamTarget(stream, { chunkSize: 16 << 20 }) : new ArrayBufferTarget();
  const muxer = new Muxer({ target, video: { codec: mc, width: vt.width, height: vt.height }, audio: { codec: ac.mux, numberOfChannels: 2, sampleRate: p.sampleRate }, fastStart: stream ? false : 'in-memory', firstTimestampBehavior: 'offset' });
  let encError: Error | null = null;
  const aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: e => (encError = e as Error) });
  aenc.configure(ac.cfg);
  const start = p.video.offset, len = Math.round(durSec * p.sampleRate);
  // Long films keep their original sound in the video file (not in the engine): stream-decode it and
  // mix it in, block by block, exactly as it plays from the video during editing.
  let src: { blob: Blob; track: typeof d.audio } = { blob, track: d.audio };
  if (p.video.audioMode === 'element' && p.video.altAudioId) {   // background without voices replaces the film's sound
    const ab = await getMediaBlob(p.video.altAudioId);
    if (ab) { const ad = await demux(ab); if (ad.audio) src = { blob: ab, track: ad.audio }; }
  }
  const origGain = p.video.volume ?? 1;
  const element = p.video.audioMode === 'element' && !!src.track;
  /** A fresh pass over the final mix (engine render + the film's own sound), block by block. */
  const mixSource = () => {
    const audio = renderBlocks(w, p, id => runtime.pcm.get(id), start, start + len);
    const orig = element ? audioStream(src.blob, src.track!, w, p.sampleRate) : null;
    return {
      async next(): Promise<[Float32Array, Float32Array] | null> {
        const nb = audio.next(); if (nb.done) { orig?.close(); return null; }
        const [l, r] = nb.value.channels; const n = l.length;
        if (orig) { const [ol, or] = await orig.read(n); for (let i = 0; i < n; i++) { l[i] += ol[i] * origGain; r[i] += or[i] * origGain; } }
        return [l, r];
      },
    };
  };
  // Loudness to the project's delivery profile: measure the whole mix first, then encode with gain and a
  // true-peak limiter (two passes, constant memory).
  const prof = LOUDNESS_PROFILES.find(x => x.id === p.settings.loudnessProfile) ?? LOUDNESS_PROFILES[0];
  let norm: StreamNormaliser | null = null, loud: LoudnessReport | undefined;
  if (p.settings.normalizeExport !== false) {
    opts.onProgress?.(0, 'Measuring loudness');
    const meter = new LoudnessMeter(p.sampleRate, 2);
    const ms = mixSource(); let done = 0;
    for (let b = await ms.next(); b; b = await ms.next()) {
      if (opts.signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
      meter.push(b); done += b[0].length; opts.onProgress?.(0.3 * done / len, 'Measuring loudness');
    }
    const before = meter.integrated(), tp = meter.truePeakDb();
    const plan = normalisationPlan(before, tp, prof.targetLufs, prof.maxTruePeak);
    if (Number.isFinite(before)) { norm = new StreamNormaliser(p.sampleRate, plan.gainDb, plan.ceilingDb); loud = { profile: prof.name, target: prof.targetLufs, before, after: before, truePeakDb: tp, gainDb: plan.gainDb, limited: plan.limit }; }
  }
  const mix = mixSource();
  let outPos = 0;       // samples sent to the encoder
  let audioUpTo = 0;    // seconds of audio already sent to the encoder
  const encodeBlock = async (l: Float32Array, r: Float32Array) => {
    const n = Math.min(l.length, len - outPos); if (n <= 0) return;
    for (let o = 0; o < n; o += 4800) {
      const k = Math.min(4800, n - o);
      const data = new Float32Array(k * 2); data.set(l.subarray(o, o + k), 0); data.set(r.subarray(o, o + k), k);
      const ad = new AudioData({ format: 'f32-planar', sampleRate: p.sampleRate, numberOfFrames: k, numberOfChannels: 2, timestamp: Math.round(((outPos + o) / p.sampleRate) * 1e6), data });
      aenc.encode(ad); ad.close();
    }
    outPos += n; audioUpTo = outPos / p.sampleRate;
    while (aenc.encodeQueueSize > 16) await new Promise(res => setTimeout(res, 2));
  };
  let mixDone = false;
  const pushAudioUntil = async (tSec: number) => {
    while (!mixDone && audioUpTo < Math.min(tSec, durSec)) {
      const b = await mix.next();
      if (!b) { mixDone = true; if (norm) { const [l, r] = norm.drain(); await encodeBlock(l, r); } break; }
      const [l, r] = norm ? norm.process(b[0], b[1]) : b;
      await encodeBlock(l, r);
    }
  };
  const meta = { decoderConfig: { codec: vt.codec, codedWidth: vt.width, codedHeight: vt.height, description: vt.description } } as EncodedVideoChunkMetadata;
  const t0v = vt.samples.length ? Math.min(...vt.samples.slice(0, 16).map(s => s.time)) : 0;
  let i = 0;
  for await (const { s, data } of readSamples(blob, vt.samples)) {
    if (opts.signal?.aborted) { await stream?.abort().catch(() => {}); throw new DOMException('Export cancelled', 'AbortError'); }
    if (encError) throw encError;
    await pushAudioUntil(s.time - t0v + 10);   // keep audio ~10 s ahead: tracks stay interleaved
    muxer.addVideoChunkRaw(data, s.key ? 'key' : 'delta', Math.round((s.time - t0v) * 1e6), Math.round(s.dur * 1e6), i === 0 ? meta : undefined, Math.max(0, Math.round((s.time - s.dts) * 1e6)));
    if (++i % 200 === 0) opts.onProgress?.((norm ? 0.3 : 0) + (norm ? 0.7 : 1) * i / vt.samples.length, 'Copying video, encoding sound');
  }
  await pushAudioUntil(durSec + 1);
  if (loud && norm) Object.assign(loud, norm.report());
  await aenc.flush(); aenc.close();
  if (encError) throw encError;
  muxer.finalize();
  opts.onProgress?.(1, 'Checking the file');
  let bytes = new Uint8Array(0), checkBlob: Blob;
  if (stream) { await stream.close(); checkBlob = await handle!.getFile(); }
  else { bytes = new Uint8Array((target as ArrayBufferTarget).buffer); checkBlob = new Blob([bytes as BlobPart]); }
  // Verification: parse the produced file again and compare tracks and durations.
  const back = await demux(checkBlob);
  const bv = back.video, ba = back.audio;
  const checks = [
    bv ? `video track ${bv.codec} ${bv.width}×${bv.height}, ${bv.samples.length} frames copied (of ${vt.samples.length}), ${bv.duration.toFixed(3)} s` : 'NO video track',
    ba ? `audio track ${ba.codec} ${ba.sampleRate} Hz ${ba.channels} ch, ${ba.duration.toFixed(3)} s` : 'NO audio track',
    `source video ${durSec.toFixed(3)} s; stream copied without re-encoding`,
    ...(element ? [src.blob === blob ? 'original sound streamed from the video file and mixed in' : 'background without voices streamed and mixed in'] : []),
    ...(loud ? [`loudness ${loud.profile}: ${loud.before.toFixed(1)} → ${loud.after.toFixed(1)} LUFS (target ${loud.target}), true peak ${loud.truePeakDb.toFixed(1)} dBTP${loud.limited ? ', limiter active' : ''}`] : []),
  ];
  const verified = !!bv && !!ba && bv.samples.length === vt.samples.length && Math.abs(bv.duration - durSec) < 0.1 && Math.abs(ba.duration - durSec) < 0.1;
  const info = stream ? { tracks: [], fastStart: false } as unknown as Mp4Info : inspectMp4(bytes);
  import('./diagnostics').then(m => m.noteTiming('video export (copy)', performance.now() - t0, `${vt.samples.length} frames, ${durSec.toFixed(0)} s, verified=${verified}`)).catch(() => {});
  return { loudness: loud, mode: 'copy', savedAs: handle?.name, bytes, info, videoCodec: vt.codec + ' (copied)', audioCodec: ac.cfg.codec, frames: vt.samples.length, ms: performance.now() - t0, checks, verified };
}

async function exportReencode(opts: ExportOpts): Promise<VideoExportResult> {
  const p = store.state.project; const w = runtime.wasm;
  if (!p || !w || !p.video) throw new Error('Project has no video reference');
  const media = byId(p.media, p.video.mediaId); const url = getVideoUrl(p.video.mediaId);
  if (!media || !url) throw new Error('Video media not loaded');
  const t0 = performance.now();
  const fps = fpsValue(FPS[p.fps]);
  const width = (media.width ?? 1280) & ~1, height = (media.height ?? 720) & ~1;
  const frames = Math.max(1, Math.floor(media.durationSec * fps + 1e-6));
  const durSec = frames / fps;
  const vc = await pickVideoCodec(width, height, fps);
  const ac = await pickAudioCodec(p.sampleRate);
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({ target, video: { codec: vc.mux, width, height, frameRate: fps }, audio: { codec: ac.mux, numberOfChannels: 2, sampleRate: p.sampleRate }, fastStart: 'in-memory', firstTimestampBehavior: 'offset' });
  let encError: Error | null = null;
  const venc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: e => (encError = e as Error) });
  venc.configure(vc.cfg);
  const aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: e => (encError = e as Error) });
  aenc.configure(ac.cfg);

  // Audio: render the mix over the video span with the shared engine.
  opts.onProgress?.(0, 'Rendering audio');
  const start = p.video.offset, len = Math.round(durSec * p.sampleRate);
  const mix = renderProject(w, p, id => runtime.pcm.get(id), start, start + len).channels;
  const block = 4800;
  for (let o = 0; o < len; o += block) {
    const n = Math.min(block, len - o);
    const data = new Float32Array(n * 2); data.set(mix[0].subarray(o, o + n), 0); data.set(mix[1].subarray(o, o + n), n);
    const ad = new AudioData({ format: 'f32-planar', sampleRate: p.sampleRate, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((o / p.sampleRate) * 1e6), data });
    aenc.encode(ad); ad.close();
  }

  // Video: seek each frame centre, draw, optional subtitles, encode.
  const v = document.createElement('video');
  v.muted = true; v.preload = 'auto'; v.src = url; v.playsInline = true;
  await new Promise<void>((res, rej) => { v.onloadeddata = () => res(); v.onerror = () => rej(new Error('cannot load video')); });
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  const g = canvas.getContext('2d', { alpha: false })!;
  const fontPx = Math.round(height * 0.055);
  const subs = opts.burn === 'cues' ? p.cues.map(c => ({ start: c.start, end: c.end, text: cueText(c) })) : opts.burn === 'subtitles' ? p.subtitles : [];
  const gop = Math.max(1, Math.round(fps * 2));
  for (let i = 0; i < frames; i++) {
    if (opts.signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
    if (encError) throw encError;
    await seekTo(v, Math.min(media.durationSec - 1e-3, (i + 0.5) / fps));
    g.drawImage(v, 0, 0, width, height);
    if (subs.length) {
      const pos = start + Math.round((i / fps) * p.sampleRate);
      const s = subs.find(x => pos >= x.start && pos < x.end);
      if (s?.text) {
        g.font = `600 ${fontPx}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'bottom';
        g.lineJoin = 'round'; g.lineWidth = Math.max(2, fontPx / 7); g.strokeStyle = '#000'; g.fillStyle = '#fff';
        const lines = s.text.split('\n'); const lh = fontPx * 1.2;
        lines.forEach((ln, k) => { const y = height * 0.93 - (lines.length - 1 - k) * lh; g.strokeText(ln, width / 2, y); g.fillText(ln, width / 2, y); });
      }
    }
    const frame = new VideoFrame(canvas, { timestamp: Math.round((i / fps) * 1e6), duration: Math.round(1e6 / fps) });
    venc.encode(frame, { keyFrame: i % gop === 0 });
    frame.close();
    while (venc.encodeQueueSize > 8) await new Promise(r => setTimeout(r, 2));
    if (i % 10 === 0) opts.onProgress?.(i / frames, 'Encoding video');
  }
  await venc.flush(); await aenc.flush();
  if (encError) throw encError;
  muxer.finalize();
  venc.close(); aenc.close(); v.removeAttribute('src'); v.load();
  const bytes = new Uint8Array(target.buffer);
  const info = inspectMp4(bytes);
  const vt = info.tracks.find(t => t.handler === 'vide'), at = info.tracks.find(t => t.handler === 'soun');
  const checks = [
    vt ? `video track ${vt.codec} ${vt.width}×${vt.height}, ${vt.durationSec.toFixed(3)} s` : 'NO video track',
    at ? `audio track ${at.codec} ${at.sampleRate} Hz ${at.channels} ch, ${at.durationSec.toFixed(3)} s` : 'NO audio track',
    `expected ${durSec.toFixed(3)} s (${frames} frames @ ${fps.toFixed(3)} fps)`,
  ];
  const verified = !!vt && !!at && Math.abs(vt.durationSec - durSec) <= 1.5 / fps && Math.abs(at.durationSec - durSec) <= 0.05 && info.fastStart;
  return { mode: 'reencode', bytes, info, videoCodec: vc.cfg.codec, audioCodec: ac.cfg.codec, frames, ms: performance.now() - t0, checks, verified };
}
