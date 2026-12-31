export interface PackItem { id: string; samples: number }
export interface PackedItem { id: string; start: number; end: number }
export interface PackWindow { items: PackedItem[]; samples: number }

export function packItems(items: PackItem[], rate: number, maxSec = 28, gapSec = 1.0): PackWindow[] {
  const out: PackWindow[] = [];
  const gap = Math.round(gapSec * rate), max = Math.round(maxSec * rate);
  let cur: PackWindow | null = null;
  for (const it of items) {
    if (it.samples > max) { out.push({ items: [{ id: it.id, start: 0, end: it.samples / rate }], samples: it.samples }); cur = null; continue; }
    const need = (cur && cur.items.length ? gap : gap) + it.samples;
    if (!cur || cur.samples + need + gap > max) { cur = { items: [], samples: 0 }; out.push(cur); }
    const start = cur.samples + gap;
    cur.items.push({ id: it.id, start: start / rate, end: (start + it.samples) / rate });
    cur.samples = start + it.samples;
  }
  for (const w of out) if (w.items.length > 1 || w.items[0].start > 0) w.samples += gap;
  return out;
}

export function buildWindow(w: PackWindow, pcm: Map<string, Float32Array>, rate: number): Float32Array {
  const out = new Float32Array(w.samples);
  for (const it of w.items) { const x = pcm.get(it.id)!; out.set(x.subarray(0, Math.min(x.length, w.samples - Math.round(it.start * rate))), Math.round(it.start * rate)); }
  return out;
}

export interface TimedChunk { start: number; end: number | null; text: string }
export function assignChunks(w: PackWindow, chunks: TimedChunk[], windowSec: number): { texts: Map<string, string>; ambiguous: Set<string> } {
  const texts = new Map<string, string>(), ambiguous = new Set<string>();
  for (const c of chunks) {
    const s = Math.max(0, c.start), e = Math.max(s + 0.05, c.end ?? windowSec), dur = e - s;
    const ov = w.items.map(it => ({ id: it.id, o: Math.max(0, Math.min(e, it.end + 0.35) - Math.max(s, it.start - 0.35)) })).sort((a, b) => b.o - a.o);
    if (!ov.length || ov[0].o <= 0) continue;
    if (ov[1] && ov[1].o > 0.25 && ov[1].o > 0.3 * dur) { ambiguous.add(ov[0].id); ambiguous.add(ov[1].id); continue; }
    const t = c.text.trim(); if (!t) continue;
    const prev = texts.get(ov[0].id);
    const norm = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (prev && norm(prev).endsWith(norm(t))) continue;
    texts.set(ov[0].id, prev ? `${prev} ${t}` : t);
  }
  for (const it of w.items) {
    const tx = texts.get(it.id);
    if (tx && tx.replace(/\s+/g, '').length > 25 * Math.max(0.5, it.end - it.start) + 10) { ambiguous.add(it.id); texts.delete(it.id); }
  }
  return { texts, ambiguous };
}
