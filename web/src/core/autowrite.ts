/** Writing volume automation from fader moves during playback (touch / latch / write), like a mixing console.
 * Values are the track's automation offset in dB (on top of its fader gain), as in Track.automation. */
export type AutoMode = 'off' | 'touch' | 'latch' | 'write';
export interface AutoPt { pos: number; db: number }
export interface AutoPass {
  mode: Exclude<AutoMode, 'off'>;
  /** Playback start and stop (samples). */
  start: number; end: number;
  /** Fader value when playback started (used by write mode before the first touch). */
  startDb: number;
  /** One segment per touch (pointer down … up), points sorted by position. */
  segments: AutoPt[][];
}

export const AUTO_MIN_DB = -24, AUTO_MAX_DB = 6;

export function valueAt(pts: AutoPt[], pos: number): number {
  if (!pts.length) return 0;
  if (pos <= pts[0].pos) return pts[0].db;
  const last = pts[pts.length - 1];
  if (pos >= last.pos) return last.db;
  let lo = 0, hi = pts.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m].pos <= pos) lo = m; else hi = m; }
  const a = pts[lo], b = pts[hi];
  return b.pos === a.pos ? b.db : a.db + (b.db - a.db) * (pos - a.pos) / (b.pos - a.pos);
}

/** Drop points that change less than `stepDb` from the last kept one; the last point of a segment is kept. */
export function thin(pts: AutoPt[], stepDb = 0.25): AutoPt[] { return thinBy(pts, stepDb); }
function thinBy(pts: AutoPt[], stepDb: number): AutoPt[] {
  const out: AutoPt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (!out.length || i === pts.length - 1 || Math.abs(p.db - out[out.length - 1].db) >= stepDb) out.push(p);
  }
  return out;
}

/** Value range of a curve: volume offset in dB (default) or pan (-1…1). `neutral` = value meaning "no automation". */
export interface LaneRange { min: number; max: number; step: number; thinStep: number; neutral?: number }
export const VOLUME_LANE: LaneRange = { min: AUTO_MIN_DB, max: AUTO_MAX_DB, step: 0.1, thinStep: 0.25, neutral: 0 };
export const PAN_LANE: LaneRange = { min: -1, max: 1, step: 0.01, thinStep: 0.02 };

/** Merge one playback pass into the existing curve. `rate` is the sample rate (for the 10 ms lead-in and 50 ms return). */
export function mergePass(base: AutoPt[], pass: AutoPass, rate: number, range: LaneRange = VOLUME_LANE): AutoPt[] {
  const clampDb = (v: number) => Math.max(range.min, Math.min(range.max, Number((Math.round(v / range.step) * range.step).toFixed(6))));
  const thin = (pts: AutoPt[]) => thinBy(pts, range.thinStep);
  const segs = pass.segments.map(s => [...s].sort((a, b) => a.pos - b.pos).map(p => ({ pos: Math.round(p.pos), db: clampDb(p.db) }))).filter(s => s.length);
  const lead = Math.round(rate * 0.01), glide = Math.round(rate * 0.05);
  const ranges: { from: number; to: number; pts: AutoPt[] }[] = [];
  if (pass.mode === 'touch') {
    for (const s of segs) {
      const a = s[0].pos, b = s[s.length - 1].pos;
      ranges.push({ from: a - lead, to: b + glide, pts: [{ pos: a - lead, db: valueAt(base, a - lead) }, ...thin(s), { pos: b + glide, db: valueAt(base, b + glide) }] });
    }
  } else if (segs.length || pass.mode === 'write') {
    // latch: from the first touch to the stop; write: the whole pass. Between and after touches the last value is held.
    const from = pass.mode === 'write' ? pass.start : segs[0][0].pos - lead;
    const end = Math.max(pass.end, ...segs.map(s => s[s.length - 1].pos));
    const pts: AutoPt[] = pass.mode === 'write'
      ? [{ pos: from - lead, db: valueAt(base, from - lead) }, { pos: from, db: clampDb(pass.startDb) }]
      : [{ pos: from, db: valueAt(base, from) }];
    for (const s of segs) {
      const held = pts[pts.length - 1].db;
      if (s[0].pos - lead > pts[pts.length - 1].pos) pts.push({ pos: s[0].pos - lead, db: held });
      pts.push(...thin(s));
    }
    pts.push({ pos: end, db: pts[pts.length - 1].db });
    pts.push({ pos: end + glide, db: valueAt(base, end + glide) });
    ranges.push({ from: pts[0].pos, to: end + glide, pts });
  }
  let out = [...base];
  for (const r of ranges) out = [...out.filter(p => p.pos < r.from || p.pos > r.to), ...r.pts];
  out = out.filter(p => p.pos >= 0).sort((a, b) => a.pos - b.pos);
  // Remove duplicates at the same position (keep the later, i.e. written, value) and collapse flat runs at 0 dB.
  const dedup: AutoPt[] = [];
  for (const p of out) { if (dedup.length && dedup[dedup.length - 1].pos === p.pos) dedup[dedup.length - 1] = p; else dedup.push(p); }
  return range.neutral !== undefined && dedup.every(p => p.db === range.neutral) ? [] : dedup;
}
