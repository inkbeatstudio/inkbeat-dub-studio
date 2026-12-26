// Pure editing operations on a draft Project (used inside History.apply).
import {
  Project, Clip, Cue, Take, Track, Character, MediaAsset, ID, uid, makeTrack, byId, TrackKind, TRACK_COLORS, SubtitleCue,
} from './model';
import { FPS, snapToFrame, msToSamples } from './time';

export class EditError extends Error {}

const mediaFrames = (p: Project, mediaId: ID) => byId(p.media, mediaId)?.frames ?? Infinity;

export function addTrack(p: Project, name: string, kind: TrackKind = 'audio'): Track {
  const t = makeTrack(name, kind, p.tracks.length);
  p.tracks.push(t);
  return t;
}

export function removeTrack(p: Project, trackId: ID) {
  p.tracks = p.tracks.filter(t => t.id !== trackId);
  p.clips = p.clips.filter(c => c.trackId !== trackId);
  for (const ch of p.characters) if (ch.trackId === trackId) ch.trackId = undefined;
}

export function moveTrack(p: Project, trackId: ID, dir: -1 | 1) {
  const i = p.tracks.findIndex(t => t.id === trackId), j = i + dir;
  if (i < 0 || j < 0 || j >= p.tracks.length) return;
  [p.tracks[i], p.tracks[j]] = [p.tracks[j], p.tracks[i]];
}

export function addMedia(p: Project, m: MediaAsset) { if (!byId(p.media, m.id)) p.media.push(m); }

export function addClip(p: Project, c: Omit<Clip, 'id'> & { id?: ID }): Clip {
  if (!byId(p.tracks, c.trackId)) throw new EditError('Unknown track');
  if (c.length <= 0) throw new EditError('Clip length must be positive');
  const clip: Clip = { ...c, id: c.id ?? uid(), start: Math.max(0, Math.round(c.start)) };
  p.clips.push(clip);
  return clip;
}

function getClip(p: Project, id: ID): Clip {
  const c = byId(p.clips, id);
  if (!c) throw new EditError('Unknown clip');
  const t = byId(p.tracks, c.trackId);
  if (t?.locked) throw new EditError('Track is locked');
  return c;
}

export function snap(p: Project, pos: number): number {
  if (!p.settings.snap) return Math.round(pos);
  // snap to frame grid; also to cue boundaries / markers within 1 frame
  const f = FPS[p.fps];
  const frame = snapToFrame(pos, p.sampleRate, f);
  const tol = p.sampleRate * f.den / f.num;
  let best = frame, bd = Math.abs(pos - frame);
  for (const c of p.cues) for (const b of [c.start, c.end]) { const d = Math.abs(pos - b); if (d < tol && d < bd) { best = b; bd = d; } }
  for (const m of p.markers) { const d = Math.abs(pos - m.pos); if (d < tol && d < bd) { best = m.pos; bd = d; } }
  return best;
}

export function moveClip(p: Project, id: ID, newStart: number, newTrackId?: ID) {
  const c = getClip(p, id);
  c.start = Math.max(0, Math.round(newStart));
  if (newTrackId && newTrackId !== c.trackId) {
    const t = byId(p.tracks, newTrackId);
    if (!t) throw new EditError('Unknown track');
    if (t.locked) throw new EditError('Track is locked');
    c.trackId = newTrackId;
  }
}

/** Trim the left edge to `newStart` keeping audio in place (adjusts srcOffset). */
export function trimClipStart(p: Project, id: ID, newStart: number) {
  const c = getClip(p, id);
  const end = c.start + c.length;
  let delta = Math.round(newStart) - c.start;
  delta = Math.max(delta, -c.srcOffset, -c.start);  // cannot extend before media start / timeline 0
  delta = Math.min(delta, c.length - 1);
  c.start += delta; c.srcOffset += delta; c.length = end - c.start;
  c.fadeIn = Math.min(c.fadeIn, c.length); c.fadeOut = Math.min(c.fadeOut, c.length);
}

export function trimClipEnd(p: Project, id: ID, newEnd: number) {
  const c = getClip(p, id);
  const maxLen = mediaFrames(p, c.mediaId) - c.srcOffset;
  c.length = Math.max(1, Math.min(Math.round(newEnd) - c.start, maxLen));
  c.fadeIn = Math.min(c.fadeIn, c.length); c.fadeOut = Math.min(c.fadeOut, c.length);
}

export function splitClip(p: Project, id: ID, at: number): Clip | null {
  const c = getClip(p, id);
  at = Math.round(at);
  if (at <= c.start || at >= c.start + c.length) return null;
  const leftLen = at - c.start;
  const right: Clip = { ...c, id: uid(), start: at, srcOffset: c.srcOffset + leftLen, length: c.length - leftLen, fadeIn: 0 };
  c.length = leftLen; c.fadeOut = 0;
  p.clips.push(right);
  return right;
}

export function splitAt(p: Project, at: number, trackId?: ID): number {
  let n = 0;
  for (const c of [...p.clips]) if ((!trackId || c.trackId === trackId) && at > c.start && at < c.start + c.length) { if (splitClip(p, c.id, at)) n++; }
  return n;
}

export function deleteClip(p: Project, id: ID) {
  getClip(p, id);
  p.clips = p.clips.filter(c => c.id !== id);
  for (const t of p.takes) if (t.clipId === id) t.clipId = undefined;
}

export function duplicateClip(p: Project, id: ID): Clip {
  const c = getClip(p, id);
  const d = { ...c, id: uid(), start: c.start + c.length };
  p.clips.push(d);
  return d;
}

export function setClipProps(p: Project, id: ID, props: Partial<Pick<Clip, 'gainDb' | 'fadeIn' | 'fadeOut' | 'muted' | 'name' | 'color'>>) {
  const c = getClip(p, id);
  if (props.gainDb !== undefined) c.gainDb = Math.max(-60, Math.min(24, props.gainDb));
  if (props.fadeIn !== undefined) c.fadeIn = Math.max(0, Math.min(Math.round(props.fadeIn), c.length));
  if (props.fadeOut !== undefined) c.fadeOut = Math.max(0, Math.min(Math.round(props.fadeOut), c.length));
  if (props.muted !== undefined) c.muted = props.muted;
  if (props.name !== undefined) c.name = props.name;
  if (props.color !== undefined) c.color = props.color;
}

export function updateTrack(p: Project, id: ID, props: Partial<Track>) {
  const t = byId(p.tracks, id);
  if (!t) throw new EditError('Unknown track');
  Object.assign(t, props, { id: t.id });
  t.gainDb = Math.max(-96, Math.min(12, t.gainDb));
  t.pan = Math.max(-1, Math.min(1, t.pan));
}

// ---- cues -----------------------------------------------------------------
export function renumberCues(p: Project) {
  p.cues.sort((a, b) => a.start - b.start || a.end - b.end);
  p.cues.forEach((c, i) => (c.number = i + 1));
}

export function addCue(p: Project, start: number, end: number, props: Partial<Cue> = {}): Cue {
  if (end <= start) throw new EditError('Cue end must be after start');
  const c: Cue = { id: uid(), number: 0, start: Math.round(start), end: Math.round(end), original: '', translation: '', adapted: '', approved: '', emotion: '', notes: '', status: 'todo', origin: 'manual', ...props };
  p.cues.push(c);
  renumberCues(p);
  return c;
}

export function updateCue(p: Project, id: ID, props: Partial<Cue>) {
  const c = byId(p.cues, id);
  if (!c) throw new EditError('Unknown cue');
  Object.assign(c, props, { id: c.id });
  if (c.end <= c.start) throw new EditError('Cue end must be after start');
  if (props.start !== undefined || props.end !== undefined) renumberCues(p);
}

export function deleteCue(p: Project, id: ID, keepTakes = true) {
  p.cues = p.cues.filter(c => c.id !== id);
  if (!keepTakes) {
    const clipIds = new Set(p.takes.filter(t => t.cueId === id).map(t => t.clipId));
    p.clips = p.clips.filter(c => !clipIds.has(c.id));
    p.takes = p.takes.filter(t => t.cueId !== id);
  }
  renumberCues(p);
}

export function addCharacter(p: Project, name: string, props: Partial<Character> = {}): Character {
  const ch: Character = { id: uid(), name, aliases: [], actor: '', color: TRACK_COLORS[(p.characters.length + 1) % TRACK_COLORS.length], voice: '', pronunciation: '', notes: '', ...props };
  p.characters.push(ch);
  return ch;
}

/** Dialogue track for a character (created on demand). */
export function ensureCharacterTrack(p: Project, characterId?: ID): Track {
  const ch = byId(p.characters, characterId);
  if (ch?.trackId) { const t = byId(p.tracks, ch.trackId); if (t) return t; }
  const name = ch ? `${ch.name} / VO` : 'Dialogue';
  let t = p.tracks.find(x => x.kind === 'dialogue' && x.name === name);
  if (!t) { t = addTrack(p, name, 'dialogue'); if (ch) t.color = ch.color; t.characterId = ch?.id; }
  if (ch) ch.trackId = t.id;
  return t;
}

/**
 * Register a recorded/imported take for a cue. `recordStart` is the timeline
 * sample where capture began (cue.start - preroll). Latency compensation shifts
 * the audio earlier by trimming `latencySamples` from the media start.
 */
export function addTake(p: Project, cueId: ID, media: MediaAsset, recordStart: number, latencyMs: number, input: Take['input']): Take {
  const cue = byId(p.cues, cueId);
  if (!cue) throw new EditError('Unknown cue');
  addMedia(p, media);
  const track = ensureCharacterTrack(p, cue.characterId);
  const lat = Math.max(0, msToSamples(latencyMs, p.sampleRate));
  const usable = media.frames - lat;
  if (usable <= 0) throw new EditError('Take is shorter than the latency compensation');
  const number = p.takes.filter(t => t.cueId === cueId).length + 1;
  const clip = addClip(p, {
    trackId: track.id, mediaId: media.id, name: `${String(cue.number).padStart(3, '0')} T${number}`,
    start: Math.max(0, recordStart), srcOffset: lat + Math.max(0, -recordStart), length: usable - Math.max(0, -recordStart),
    gainDb: 0, fadeIn: msToSamples(5, p.sampleRate), fadeOut: msToSamples(10, p.sampleRate), muted: false,
  });
  const take: Take = { id: uid(), cueId, mediaId: media.id, clipId: clip.id, number, createdAt: new Date().toISOString(), rating: 0, status: 'new', latencyMs, note: '', input };
  clip.takeId = take.id;
  p.takes.push(take);
  selectTake(p, cueId, take.id);
  if (cue.status === 'todo' || cue.status === 'retake') cue.status = 'recorded';
  return take;
}

/** Comping: only the selected take of a cue is audible. Originals untouched. */
export function selectTake(p: Project, cueId: ID, takeId: ID) {
  const cue = byId(p.cues, cueId);
  if (!cue) throw new EditError('Unknown cue');
  cue.selectedTakeId = takeId;
  for (const t of p.takes) if (t.cueId === cueId && t.clipId) {
    const c = byId(p.clips, t.clipId);
    if (c) c.muted = t.id !== takeId;
  }
}

export function setTakeProps(p: Project, takeId: ID, props: Partial<Pick<Take, 'rating' | 'status' | 'note'>>) {
  const t = byId(p.takes, takeId);
  if (!t) throw new EditError('Unknown take');
  if (props.rating !== undefined) t.rating = Math.max(0, Math.min(5, Math.round(props.rating)));
  if (props.status) t.status = props.status;
  if (props.note !== undefined) t.note = props.note;
  if (props.status === 'approved') {
    selectTake(p, t.cueId, t.id);
    const cue = byId(p.cues, t.cueId);
    if (cue) cue.status = 'approved';
  }
}

export function nextCue(p: Project, currentId: ID | undefined, dir: 1 | -1 = 1): Cue | undefined {
  if (!p.cues.length) return undefined;
  const i = p.cues.findIndex(c => c.id === currentId);
  if (i < 0) return p.cues[0];
  return p.cues[Math.max(0, Math.min(p.cues.length - 1, i + dir))];
}

// ---- subtitles <-> cues ----------------------------------------------------
export function cuesFromSubtitles(p: Project, subs: SubtitleCue[], field: 'original' | 'translation' = 'original'): number {
  let n = 0;
  for (const s of subs) {
    const existing = p.cues.find(c => c.start === s.start && c.end === s.end);
    let charId: ID | undefined;
    if (s.speaker) {
      const ch = p.characters.find(c => c.name.toLowerCase() === s.speaker!.toLowerCase() || c.aliases.some(a => a.toLowerCase() === s.speaker!.toLowerCase()));
      charId = (ch ?? addCharacter(p, s.speaker)).id;
    }
    if (existing) { existing[field] = s.text; if (charId && !existing.characterId) existing.characterId = charId; }
    else { addCue(p, s.start, s.end, { [field]: s.text, characterId: charId, origin: 'subtitle' }); n++; }
  }
  renumberCues(p);
  return n;
}

export function subtitlesFromCues(p: Project, field: 'best' | 'original' | 'translation' | 'adapted' | 'approved' = 'best'): SubtitleCue[] {
  return p.cues.map(c => ({
    id: c.id, start: c.start, end: c.end,
    text: field === 'best' ? (c.approved || c.adapted || c.translation || c.original) : c[field],
    speaker: byId(p.characters, c.characterId)?.name,
  })).filter(s => s.text.trim().length > 0);
}

export function addMarker(p: Project, pos: number, name: string) {
  p.markers.push({ id: uid(), pos: Math.round(pos), name, color: '#e2b35c' });
  p.markers.sort((a, b) => a.pos - b.pos);
}

export interface DuckOptions { depthDb: number; attackMs: number; releaseMs: number; padMs: number }
export const DEFAULT_DUCK: DuckOptions = { depthDb: -10, attackMs: 150, releaseMs: 400, padMs: 60 };

/** Volume automation that dips `depthDb` while any audible dialogue clip plays. */
export function duckingPoints(p: Project, targetTrackId: ID, o: DuckOptions = DEFAULT_DUCK): { pos: number; db: number }[] {
  const r = p.sampleRate, ms = (x: number) => Math.round((x * r) / 1000);
  const dlg = new Set(p.tracks.filter(t => t.kind === 'dialogue' && !t.mute && t.id !== targetTrackId).map(t => t.id));
  const iv = p.clips.filter(c => dlg.has(c.trackId) && !c.muted).map(c => [c.start - ms(o.padMs), c.start + c.length + ms(o.padMs)] as [number, number]).sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  const gap = ms(o.attackMs + o.releaseMs);
  for (const [a, b] of iv) { const last = merged[merged.length - 1]; if (last && a - last[1] < gap) last[1] = Math.max(last[1], b); else merged.push([a, b]); }
  const pts: { pos: number; db: number }[] = [];
  for (const [a, b] of merged) {
    const a0 = Math.max(0, a - ms(o.attackMs)), a1 = Math.max(a0 + 1, a);
    pts.push({ pos: a0, db: 0 }, { pos: a1, db: o.depthDb }, { pos: Math.max(a1, b), db: o.depthDb }, { pos: Math.max(a1, b) + ms(o.releaseMs), db: 0 });
  }
  return pts;
}

export function setPanAutomation(p: Project, trackId: ID, pts: { pos: number; pan: number }[]) {
  const t = byId(p.tracks, trackId);
  if (!t) throw new EditError('Unknown track');
  t.panAutomation = pts.length ? [...pts].sort((a, b) => a.pos - b.pos).map(x => ({ pos: Math.max(0, Math.round(x.pos)), pan: Math.max(-1, Math.min(1, Math.round(x.pan * 100) / 100)) })) : undefined;
}

export function setAutomation(p: Project, trackId: ID, pts: { pos: number; db: number }[]) {
  const t = byId(p.tracks, trackId);
  if (!t) throw new EditError('Unknown track');
  t.automation = pts.length ? [...pts].sort((a, b) => a.pos - b.pos).map(x => ({ pos: Math.max(0, Math.round(x.pos)), db: Math.max(-96, Math.min(24, x.db)) })) : undefined;
}

/** Delete a clip and pull every later clip on the same track left by its length. */
export function rippleDelete(p: Project, clipId: ID, allTracks = false): number {
  const c = getClip(p, clipId);
  const gapStart = c.start, len = c.length;
  p.clips = p.clips.filter(x => x.id !== clipId);
  for (const t of p.takes) if (t.clipId === clipId) t.clipId = undefined;
  let moved = 0;
  for (const x of p.clips) {
    if ((allTracks || x.trackId === c.trackId) && x.start >= gapStart + len) {
      if (byId(p.tracks, x.trackId)?.locked) continue;
      x.start -= len; moved++;
    }
  }
  return moved;
}

/** Slip: move the audio inside the clip without moving the clip (srcOffset). */
export function slipClip(p: Project, clipId: ID, delta: number) {
  const c = getClip(p, clipId);
  const maxOff = Math.max(0, mediaFrames(p, c.mediaId) - c.length);
  c.srcOffset = Math.max(0, Math.min(maxOff === Infinity ? c.srcOffset + delta : maxOff, Math.round(c.srcOffset + delta)));
}

export function addAutomationPoint(p: Project, trackId: ID, pos: number, db: number): number {
  const t = byId(p.tracks, trackId);
  if (!t) throw new EditError('Unknown track');
  const pts = [...(t.automation ?? [])];
  const pt = { pos: Math.max(0, Math.round(pos)), db: Math.max(-96, Math.min(24, db)) };
  let i = pts.findIndex(x => x.pos > pt.pos);
  if (i < 0) i = pts.length;
  pts.splice(i, 0, pt);
  t.automation = pts;
  return i;
}

export function moveAutomationPoint(p: Project, trackId: ID, index: number, pos: number, db: number) {
  const t = byId(p.tracks, trackId);
  if (!t?.automation?.[index]) throw new EditError('Unknown automation point');
  const pts = t.automation;
  const lo = index > 0 ? pts[index - 1].pos : 0, hi = index < pts.length - 1 ? pts[index + 1].pos : Infinity;
  pts[index] = { pos: Math.max(lo, Math.min(hi, Math.round(pos))), db: Math.max(-96, Math.min(24, db)) };
}

export function deleteAutomationPoint(p: Project, trackId: ID, index: number) {
  const t = byId(p.tracks, trackId);
  if (!t?.automation) return;
  t.automation = t.automation.filter((_, i) => i !== index);
  if (!t.automation.length) t.automation = undefined;
}
