// Video export: re-encodes the reference video frame by frame (seek + draw to
// canvas, optional burned-in subtitles) with WebCodecs and muxes it with the
// mix rendered by the shared C++ engine. Output verified with inspectMp4().
import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import { store, runtime, getVideoUrl } from './store';
import { byId, cueText } from '../core/model';
import { FPS, fpsValue } from '../core/time';
import { renderProject } from '../engine/render';
import { inspectMp4, Mp4Info } from '../core/mp4inspect';

export interface VideoExportResult { bytes: Uint8Array; info: Mp4Info; videoCodec: string; audioCodec: string; frames: number; ms: number; checks: string[]; verified: boolean }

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

export async function exportVideo(opts: { burn: 'none' | 'cues' | 'subtitles'; onProgress?: (f: number, label: string) => void; signal?: AbortSignal }): Promise<VideoExportResult> {
  const unsupported = videoExportSupported(); if (unsupported) throw new Error(unsupported);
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
  return { bytes, info, videoCodec: vc.cfg.codec, audioCodec: ac.cfg.codec, frames, ms: performance.now() - t0, checks, verified };
}
