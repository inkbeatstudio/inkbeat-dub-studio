/** Faster speech recognition of short lines: Whisper always encodes 30 s of audio, so a 2 s line costs as much as a
 * 30 s one. Short lines are packed (with silence between them) into windows of up to ~28 s, recognised once with
 * timestamps, and the text is split back by time. Lines whose text cannot be told apart safely are recognised alone. */
export interface PackItem { id: string; samples: number }
export interface PackedItem { id: string; start: number; end: number }   // seconds inside the window
export interface PackWindow { items: PackedItem[]; samples: number }

export function packItems(items: PackItem[], rate: number, maxSec = 28, gapSec = 1.0): PackWindow[] {
  const out: PackWindow[] = [];
  const gap = Math.round(gapSec * rate), max = Math.round(maxSec * rate);
  let cur: PackWindow | null = null;
  for (const it of items) {
    if (it.samples > max) { out.push({ items: [{ id: it.id, start: 0, end: it.samples / rate }], samples: it.samples }); cur = null; continue; }
    const need = (cur && cur.items.length ? gap : gap) + it.samples;   // leading silence before every line
    if (!cur || cur.samples + need + gap > max) { cur = { items: [], samples: 0 }; out.push(cur); }
    const start = cur.samples + gap;
    cur.items.push({ id: it.id, start: start / rate, end: (start + it.samples) / rate });
    cur.samples = start + it.samples;
  }
  for (const w of out) if (w.items.length > 1 || w.items[0].start > 0) w.samples += gap;   // trailing silence
  return out;
}

/** Build the window audio: silence, line, silence, line, … */
export function buildWindow(w: PackWindow, pcm: Map<string, Float32Array>, rate: number): Float32Array {
  const out = new Float32Array(w.samples);
  for (const it of w.items) { const x = pcm.get(it.id)!; out.set(x.subarray(0, Math.min(x.length, w.samples - Math.round(it.start * rate))), Math.round(it.start * rate)); }
  return out;
}

export interface TimedChunk { start: number; end: number | null; text: string }
/** Split recognised chunks back onto the lines. A chunk overlapping two lines substantially makes both ambiguous. */
export function assignChunks(w: PackWindow, chunks: TimedChunk[], windowSec: number): { texts: Map<string, string>; ambiguous: Set<string> } {
  const texts = new Map<string, string>(), ambiguous = new Set<string>();
  for (const c of chunks) {
    const s = Math.max(0, c.start), e = Math.max(s + 0.05, c.end ?? windowSec), dur = e - s;
    const ov = w.items.map(it => ({ id: it.id, o: Math.max(0, Math.min(e, it.end + 0.35) - Math.max(s, it.start - 0.35)) })).sort((a, b) => b.o - a.o);
    if (!ov.length || ov[0].o <= 0) continue;                              // text in a silence gap (hallucination) is dropped
    if (ov[1] && ov[1].o > 0.25 && ov[1].o > 0.3 * dur) { ambiguous.add(ov[0].id); ambiguous.add(ov[1].id); continue; }
    const t = c.text.trim(); if (!t) continue;
    texts.set(ov[0].id, texts.has(ov[0].id) ? `${texts.get(ov[0].id)} ${t}` : t);
  }
  return { texts, ambiguous };
}
