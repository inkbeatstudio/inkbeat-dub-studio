// Media import / decode helpers (browser).
import { decodeWav } from '../core/wav';
import { MediaAsset, uid } from '../core/model';
import type { IbWasm } from '../engine/wasm';
import { mixToMono } from '../core/vad';

export const MAX_ENGINE_AUDIO_SEC = 20 * 60; // decode original video audio into the engine up to 20 min

export function isVideoFile(f: { name: string; type: string }) { return f.type.startsWith('video/') || /\.(mp4|m4v|mov|mkv|webm)$/i.test(f.name); }
export function isAudioFile(f: { name: string; type: string }) { return f.type.startsWith('audio/') || /\.(wav|mp3|flac|ogg|opus|m4a|aac)$/i.test(f.name); }
export function isSubtitleFile(f: { name: string }) { return /\.(srt|vtt|ass|ssa)$/i.test(f.name); }

/** Decode to float PCM at `rate` (max 2 channels). WAV at the project rate is decoded exactly. */
export async function decodeToPcm(buf: ArrayBuffer, rate: number): Promise<{ channels: Float32Array[]; sourceRate: number; exact: boolean }> {
  const u8 = new Uint8Array(buf);
  const isWav = u8.length > 12 && String.fromCharCode(...u8.slice(0, 4)) === 'RIFF' && String.fromCharCode(...u8.slice(8, 12)) === 'WAVE';
  if (isWav) {
    try {
      const d = decodeWav(u8);
      if (d.sampleRate === rate) return { channels: d.channels.slice(0, 2), sourceRate: rate, exact: true };
    } catch { /* fall back to browser decoder */ }
  }
  const ctx = new OfflineAudioContext(2, 1, rate);
  const ab = await ctx.decodeAudioData(buf.slice(0));
  const chs: Float32Array[] = [];
  for (let c = 0; c < Math.min(2, ab.numberOfChannels); c++) chs.push(ab.getChannelData(c).slice());
  return { channels: chs, sourceRate: ab.sampleRate, exact: false };
}

export function probeVideo(url: string): Promise<{ duration: number; width: number; height: number }> {
  return new Promise((res, rej) => {
    const v = document.createElement('video');
    v.preload = 'metadata'; v.muted = true;
    v.onloadedmetadata = () => res({ duration: v.duration, width: v.videoWidth, height: v.videoHeight });
    v.onerror = () => rej(new Error('This browser cannot decode the video (codec/container unsupported)'));
    v.src = url;
  });
}

export async function sha256Hex(data: ArrayBuffer): Promise<string | undefined> {
  if (!globalThis.crypto?.subtle) return undefined;
  const h = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, '0')).join('');
}

/** File fingerprint for relinking: full SHA-256 up to 256 MB; above that a quick hash of size + first
 *  and last 4 MB ("q:" prefix), so a 5 GB film is never read whole just to identify it. */
export async function mediaFingerprint(blob: Blob, whole?: ArrayBuffer): Promise<string | undefined> {
  if (blob.size <= 256 << 20) return sha256Hex(whole ?? await blob.arrayBuffer());
  const head = new Uint8Array(await blob.slice(0, 4 << 20).arrayBuffer()), tail = new Uint8Array(await blob.slice(blob.size - (4 << 20)).arrayBuffer());
  const size = new TextEncoder().encode(String(blob.size));
  const all = new Uint8Array(size.length + head.length + tail.length); all.set(size); all.set(head, size.length); all.set(tail, size.length + head.length);
  const h = await sha256Hex(all.buffer);
  return h && 'q:' + h;
}

export interface ImportedMedia { asset: MediaAsset; blob: Blob; pcm?: Float32Array[]; videoUrl?: string; warning?: string }

export async function importMediaFile(file: File, rate: number, source: MediaAsset['source'] = 'import', onStage?: (stage: string) => void): Promise<ImportedMedia> {
  const base0 = { id: uid(), name: file.name, mime: file.type || 'application/octet-stream', size: file.size, createdAt: new Date().toISOString(), source };
  if (isVideoFile(file)) {
    const url = URL.createObjectURL(file);
    onStage?.('Reading video');
    const meta = await probeVideo(url);
    let pcm: Float32Array[] | undefined; let warning: string | undefined; let checksum: string | undefined;
    if (meta.duration <= MAX_ENGINE_AUDIO_SEC) {
      // Short enough to hold the original audio in the engine (playback, mixing, export).
      onStage?.('Loading file');
      const buf = await file.arrayBuffer();
      onStage?.('Decoding audio');
      checksum = await mediaFingerprint(file, buf);
      try { pcm = (await decodeToPcm(buf, rate)).channels; }
      catch { warning = 'Video has no decodable audio track (or codec unsupported) — video only.'; }
    } else {
      // Long films are never loaded whole: the video element plays them, analysis streams the file.
      checksum = await mediaFingerprint(file);
      warning = `Long video (${Math.round(meta.duration / 60)} min): the file is read in parts; the original sound plays from the video and is included in the exported video. Removing the original voices works for videos up to 20 min for now.`;
    }
    const frames = pcm?.[0]?.length ?? 0;
    return { asset: { ...base0, checksum, kind: 'video', sampleRate: rate, channels: pcm?.length ?? 0, frames, durationSec: meta.duration, width: meta.width, height: meta.height }, blob: file, pcm, videoUrl: url, warning };
  }
  onStage?.('Loading file');
  const buf = await file.arrayBuffer();
  const base = { ...base0, checksum: await mediaFingerprint(file, buf) };
  onStage?.('Decoding audio');
  const dec = await decodeToPcm(buf, rate);
  const frames = dec.channels[0].length;
  return {
    asset: { ...base, kind: 'audio', sampleRate: rate, channels: dec.channels.length, frames, durationSec: frames / rate, note: dec.exact ? undefined : `decoded and resampled from ${dec.sourceRate} Hz by the browser` },
    blob: file, pcm: dec.channels,
  };
}

/** Multi-resolution waveform: base level min/max per 256 samples (mono mix). */
export class PeakCache {
  private levels = new Map<string, Float32Array[]>();
  constructor(private wasm: () => IbWasm | null) {}
  compute(mediaId: string, chs: Float32Array[]) {
    const w = this.wasm(); if (!w) return;
    const mono = mixToMono(chs);
    const base = w.peaks(mono, 256);
    const lv: Float32Array[] = [base];
    let cur = base;
    while (cur.length > 2 * 64) {
      const n = Math.ceil(cur.length / 4);
      const next = new Float32Array(n * 2 - (n * 2) % 2);
      for (let i = 0; i < n; i++) {
        let mn = 0, mx = 0;
        for (let k = i * 2; k < Math.min(i * 2 + 2, cur.length / 2); k++) { mn = Math.min(mn, cur[2 * k]); mx = Math.max(mx, cur[2 * k + 1]); }
        next[2 * i] = mn; next[2 * i + 1] = mx;
      }
      lv.push(next); cur = next;
    }
    this.levels.set(mediaId, lv);
  }
  has(id: string) { return this.levels.has(id); }
  /** Pick level whose bucket (256*2^k samples) best fits samplesPerPixel. */
  get(mediaId: string, samplesPerPixel: number): { data: Float32Array; spp: number } | null {
    const lv = this.levels.get(mediaId); if (!lv) return null;
    let k = 0, spp = 256;
    while (k + 1 < lv.length && spp * 2 <= samplesPerPixel) { k++; spp *= 2; }
    return { data: lv[k], spp };
  }
  drop(id: string) { this.levels.delete(id); }
}

export function downloadBytes(data: Uint8Array | string, name: string, mime = 'application/octet-stream') {
  // Android WebView cannot follow blob: downloads; the native app saves and opens the share sheet instead.
  if ((window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.()) {
    import('./nativeSave').then(m => m.saveNative(data, name)).catch(e => console.error('native save failed', e));
    return;
  }
  const blob = new Blob([data as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.style.display = 'none';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function pickFiles(accept: string, multiple = false): Promise<File[]> {
  return new Promise(res => {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = accept; i.multiple = multiple;
    i.onchange = () => res(Array.from(i.files ?? []));
    i.click();
  });
}
