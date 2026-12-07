// Non-destructive clip processing: render the clip's source segment through a
// function, store the result as new immutable media (source: 'process',
// parentId = original) and point the clip at it. Undo restores the original.
import { store, runtime, edit, saveNow, getDb, computePeaks } from './store';
import { byId, uid, MediaAsset, Clip, Project } from '../core/model';
import { encodeWav } from '../core/wav';
import * as E from '../core/edit';

export function clipSegment(p: Project, c: Clip): Float32Array[] | null {
  const pcm = runtime.pcm.get(c.mediaId);
  if (!pcm) return null;
  return pcm.map(ch => ch.slice(c.srcOffset, c.srcOffset + c.length));
}

export async function processClip(clipId: string, label: string, suffix: string, note: string, fn: (seg: Float32Array[], rate: number) => Float32Array[]): Promise<boolean> {
  const p = store.state.project; const db = getDb();
  const clip = p && byId(p.clips, clipId);
  if (!p || !clip || !db) return false;
  const seg = clipSegment(p, clip);
  if (!seg) throw new Error('Media audio not loaded');
  const media = byId(p.media, clip.mediaId);
  const out = fn(seg, p.sampleRate);
  if (!out.length || !out[0].length) throw new Error('Processing produced no audio');
  const bytes = encodeWav(out, p.sampleRate, 'float32', { description: `${label} of ${media?.name ?? clip.mediaId}` });
  const asset: MediaAsset = {
    id: uid(), name: `${(media?.name ?? 'clip').replace(/\.[^.]+$/, '')}_${suffix}.wav`, kind: 'audio', mime: 'audio/wav', size: bytes.length,
    sampleRate: p.sampleRate, channels: out.length, frames: out[0].length, durationSec: out[0].length / p.sampleRate,
    source: 'process', parentId: clip.mediaId, createdAt: new Date().toISOString(), note,
  };
  await db.putMedia(asset.id, new Blob([bytes as BlobPart], { type: 'audio/wav' }));
  runtime.setPcm(asset.id, out); computePeaks(asset.id, out);
  const ok = edit(`${label} (new processed copy)`, d => {
    E.addMedia(d, asset);
    const c = byId(d.clips, clipId)!;
    c.mediaId = asset.id; c.srcOffset = 0; c.length = asset.frames;
    c.fadeIn = Math.min(c.fadeIn, c.length); c.fadeOut = Math.min(c.fadeOut, c.length);
    if (!c.name.includes(`[${suffix}]`)) c.name = `${c.name} [${suffix}]`;
    for (const tk of d.takes) if (tk.clipId === c.id) tk.mediaId = asset.id;
  });
  await saveNow();
  return ok;
}

/** Ratio needed to fit the clip's audio into its cue duration (null if no cue). */
export function fitRatio(p: Project, clipId: string): { ratio: number; target: number } | null {
  const clip = byId(p.clips, clipId);
  const take = clip && p.takes.find(t => t.clipId === clip.id);
  const cue = take && byId(p.cues, take.cueId);
  if (!clip || !cue) return null;
  // speech span of the clip relative to the cue: clip covers pre-roll, so fit the part inside [cue.start, end of clip]
  const target = cue.end - cue.start;
  const within = clip.start + clip.length - Math.max(clip.start, cue.start);
  return { ratio: target / Math.max(1, within), target };
}
