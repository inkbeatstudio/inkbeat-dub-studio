// Offline rendering + export verification (WAV mix, stems, selections).
import { IbWasm, Analysis } from './wasm';
import { buildGraph, applyGraph, GraphOptions } from './graph';
import { encodeWav, decodeWav, WavFormat } from '../core/wav';
import type { Project } from '../core/model';

export type PcmProvider = (mediaId: string) => Float32Array[] | undefined;

export interface RenderResult {
  channels: [Float32Array, Float32Array]; frames: number; start: number; analysis: Analysis; ms: number;
}

export function renderProject(w: IbWasm, p: Project, pcm: PcmProvider, start: number, end: number, opt: GraphOptions = {}, onProgress?: (f: number) => void): RenderResult {
  if (end <= start) throw new Error('Empty render range');
  const t0 = (globalThis.performance ?? Date).now();
  const eng = w.createEngine(p.sampleRate, 512);
  try {
    const ids = new Map<string, number>();
    const g = buildGraph(p, opt);
    for (const c of g.clips) {
      if (ids.has(c.mediaId)) continue;
      const data = pcm(c.mediaId);
      if (data) ids.set(c.mediaId, eng.loadBuffer(data));
    }
    applyGraph(eng, g, id => ids.get(id));
    const frames = Math.round(end - start);
    const channels = eng.render(start, frames, 65536, onProgress);
    const analysis = w.analyze(channels, p.sampleRate);
    return { channels, frames, start, analysis, ms: (globalThis.performance ?? Date).now() - t0 };
  } finally { eng.destroy(); }
}

/** Render [start, end) block by block with ONE engine instance, so effect tails and automation run
 *  continuously across blocks; memory stays at one block (long films never need the whole mix in RAM). */
export function* renderBlocks(w: IbWasm, p: Project, pcm: PcmProvider, start: number, end: number, block = 48000 * 10, opt: GraphOptions = {}): Generator<{ channels: [Float32Array, Float32Array]; offset: number }> {
  const eng = w.createEngine(p.sampleRate, 512);
  try {
    const ids = new Map<string, number>();
    const g = buildGraph(p, opt);
    for (const c of g.clips) { if (ids.has(c.mediaId)) continue; const data = pcm(c.mediaId); if (data) ids.set(c.mediaId, eng.loadBuffer(data)); }
    applyGraph(eng, g, id => ids.get(id));
    for (let o = 0; o < end - start; o += block) {
      const n = Math.min(block, end - start - o);
      yield { channels: eng.render(start + o, n), offset: o };
    }
  } finally { eng.destroy(); }
}

export interface VerifiedFile { bytes: Uint8Array; frames: number; channels: number; sampleRate: number; verified: boolean; checks: string[] }

/** Encode and verify by decoding the produced bytes again (no fake success). */
export function encodeVerified(chs: Float32Array[], rate: number, format: WavFormat, timeReference = 0, description = ''): VerifiedFile {
  const bytes = encodeWav(chs, rate, format, { timeReference, description });
  const back = decodeWav(bytes);
  const checks: string[] = [];
  const frames = back.channels[0]?.length ?? 0;
  checks.push(frames === chs[0].length ? `frames ${frames} OK` : `frames ${frames} != ${chs[0].length}`);
  checks.push(back.sampleRate === rate ? `rate ${rate} OK` : `rate ${back.sampleRate} != ${rate}`);
  checks.push(back.channels.length === chs.length ? `channels ${chs.length} OK` : `channels mismatch`);
  checks.push(back.bext?.timeReference === timeReference ? `bext TimeReference ${timeReference} OK` : 'bext mismatch');
  const verified = frames === chs[0].length && back.sampleRate === rate && back.channels.length === chs.length && !back.repaired;
  return { bytes, frames, channels: chs.length, sampleRate: rate, verified, checks };
}
