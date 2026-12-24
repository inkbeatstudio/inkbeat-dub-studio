// Cue thumbnails: computed lazily in the background worker, cached per project in memory.
import { store, getMediaBlob } from './store';
import { startThumbs } from './analysisClient';

const urls = new Map<string, string>();   // `${mediaId}:${ms}` -> object URL
let running: string | null = null;
let version = 0;
const listeners = new Set<() => void>();
export const onThumbs = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const thumbVersion = () => version;

export function thumbFor(mediaId: string, sec: number): string | undefined { return urls.get(`${mediaId}:${Math.round(sec * 1000)}`); }

/** Make sure thumbnails exist for all cues of the open project (at most 400, low priority). */
export async function ensureThumbs() {
  const p = store.state.project;
  if (!p?.video || store.state.bgTask) return;
  const vid = p.video.mediaId, off = p.video.offset, r = p.sampleRate;
  const times = p.cues.slice(0, 400).map(c => Math.max(0, (c.start - off) / r)).filter(t => !urls.has(`${vid}:${Math.round(t * 1000)}`));
  const key = `${p.id}:${times.length}`;
  if (!times.length || running === key) return;
  running = key;
  try {
    const blob = await getMediaBlob(vid); if (!blob) return;
    const items = await startThumbs(blob, times).promise;
    for (const it of items) urls.set(`${vid}:${Math.round(it.time * 1000)}`, URL.createObjectURL(it.jpeg));
    version++; listeners.forEach(f => f());
  } catch { /* thumbnails are optional */ }
  finally { running = null; }
}
