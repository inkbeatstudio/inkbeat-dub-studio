import { describe, it, expect } from 'vitest';
import { createProject, migrateProject, SCHEMA_VERSION, MediaAsset, uid, ProjectFormatError } from '../src/core/model';
import * as E from '../src/core/edit';
import { History } from '../src/core/history';

const media = (frames: number): MediaAsset => ({ id: uid(), name: 'take.wav', kind: 'audio', mime: 'audio/wav', size: frames * 2, sampleRate: 48000, channels: 1, frames, durationSec: frames / 48000, source: 'recording', createdAt: '' });

describe('editing', () => {
  it('split/trim/move keep audio aligned and stay in media bounds', () => {
    const p = createProject('t');
    const tr = E.addTrack(p, 'A');
    const m = media(48000); E.addMedia(p, m);
    const c = E.addClip(p, { trackId: tr.id, mediaId: m.id, name: 'c', start: 1000, srcOffset: 0, length: 48000, gainDb: 0, fadeIn: 0, fadeOut: 0, muted: false });
    const r = E.splitClip(p, c.id, 11000)!;
    expect(c.length).toBe(10000); expect(r.start).toBe(11000); expect(r.srcOffset).toBe(10000); expect(r.length).toBe(38000);
    E.trimClipStart(p, r.id, 5000); // extend left back into media
    expect(r.start).toBe(5000); expect(r.srcOffset).toBe(4000);
    E.trimClipStart(p, r.id, 0); // cannot go before media start
    expect(r.srcOffset).toBe(0); expect(r.start).toBe(1000);
    E.trimClipEnd(p, r.id, 10 ** 9); // cannot exceed media
    expect(r.srcOffset + r.length).toBe(48000);
    E.moveClip(p, c.id, -50);
    expect(c.start).toBe(0);
    expect(E.splitClip(p, c.id, 0)).toBeNull();
  });
  it('locked tracks reject edits', () => {
    const p = createProject('t'); const tr = E.addTrack(p, 'A'); const m = media(100); E.addMedia(p, m);
    const c = E.addClip(p, { trackId: tr.id, mediaId: m.id, name: 'c', start: 0, srcOffset: 0, length: 100, gainDb: 0, fadeIn: 0, fadeOut: 0, muted: false });
    tr.locked = true;
    expect(() => E.moveClip(p, c.id, 10)).toThrow(E.EditError);
  });
  it('takes: comping, latency compensation, approval, originals preserved', () => {
    const p = createProject('t');
    const ch = E.addCharacter(p, 'Aki');
    const cue = E.addCue(p, 96000, 192000, { original: 'Hello', characterId: ch.id });
    const m1 = media(48000 * 5), m2 = media(48000 * 5);
    const t1 = E.addTake(p, cue.id, m1, cue.start - 96000, 10, 'microphone');
    const t2 = E.addTake(p, cue.id, m2, cue.start - 96000, 10, 'simulated');
    const c1 = p.clips.find(c => c.id === t1.clipId)!, c2 = p.clips.find(c => c.id === t2.clipId)!;
    expect(c1.srcOffset).toBe(480); // 10 ms at 48 kHz
    expect(c1.start).toBe(0);
    expect(c1.muted).toBe(true); expect(c2.muted).toBe(false); // newest selected
    E.setTakeProps(p, t1.id, { status: 'approved', rating: 9 });
    expect(p.takes.find(t => t.id === t1.id)!.rating).toBe(5);
    expect(c1.muted).toBe(false); expect(c2.muted).toBe(true);
    expect(p.cues[0].status).toBe('approved');
    expect(p.media.length).toBe(2); // both takes kept
    const track = p.tracks.find(t => t.id === c1.trackId)!;
    expect(track.characterId).toBe(ch.id);
    expect(t2.number).toBe(2);
  });
  it('cue numbering follows time order; subtitle import creates characters', () => {
    const p = createProject('t');
    E.addCue(p, 500, 900); E.addCue(p, 100, 400);
    expect(p.cues.map(c => c.start)).toEqual([100, 500]);
    expect(p.cues.map(c => c.number)).toEqual([1, 2]);
    expect(() => E.addCue(p, 10, 5)).toThrow();
    const n = E.cuesFromSubtitles(p, [{ id: 'a', start: 1000, end: 2000, text: 'Hi', speaker: 'Mei' }, { id: 'b', start: 100, end: 400, text: 'Existing' }]);
    expect(n).toBe(1);
    expect(p.characters.map(c => c.name)).toEqual(['Mei']);
    expect(p.cues.find(c => c.start === 100)!.original).toBe('Existing');
    expect(E.subtitlesFromCues(p).length).toBe(2);
  });
});

describe('history', () => {
  it('undo/redo and coalescing', () => {
    const h = new History(createProject('h'));
    h.apply('add track', d => { E.addTrack(d, 'A'); });
    const tid = h.project.tracks[0].id;
    for (let i = 1; i <= 5; i++) h.apply('gain', d => E.updateTrack(d, tid, { gainDb: -i }), 'gain:' + tid);
    expect(h.project.tracks[0].gainDb).toBe(-5);
    h.undo();
    expect(h.project.tracks[0].gainDb).toBe(0); // coalesced into one step
    h.undo();
    expect(h.project.tracks.length).toBe(0);
    h.redo(); h.redo();
    expect(h.project.tracks[0].gainDb).toBe(-5);
    expect(h.canRedo).toBe(false);
  });
  it('failed mutation leaves project untouched', () => {
    const h = new History(createProject('h'));
    const before = h.project;
    expect(() => h.apply('bad', d => { E.addTrack(d, 'x'); throw new Error('boom'); })).toThrow();
    expect(h.project).toBe(before);
    expect(h.canUndo).toBe(false);
  });
});

describe('migration', () => {
  it('migrates v1 seconds to v3 samples', () => {
    const v1 = { schema: 1, id: 'p', name: 'old', sampleRate: 48000, tracks: [{ id: 't', name: 'A', fx: [1, 2] }], clips: [{ id: 'c', trackId: 't', mediaId: 'm', start: 1.5, length: 2, srcOffset: 0.25 }], cues: [{ id: 'q', start: 1, end: 2.5 }], takes: [{ id: 'k' }] };
    const p = migrateProject(v1);
    expect(p.schema).toBe(SCHEMA_VERSION);
    expect(p.clips[0].start).toBe(72000); expect(p.clips[0].srcOffset).toBe(12000);
    expect(p.cues[0].end).toBe(120000);
    expect(p.takes[0].input).toBe('microphone');
    expect(p.tracks[0].fx.length).toBe(59);
    expect(p.settings.preRollMs).toBe(2000);
  });
  it('rejects newer schema and garbage', () => {
    expect(() => migrateProject({ schema: 99, id: 'x', name: 'y' })).toThrow(ProjectFormatError);
    expect(() => migrateProject('nope')).toThrow(ProjectFormatError);
    expect(() => migrateProject({ schema: 3, id: 'x', name: 'y', clips: 'bad' })).toThrow(ProjectFormatError);
  });
  it('roundtrips through JSON', () => {
    const p = createProject('rt'); E.addTrack(p, 'A'); E.addCue(p, 0, 10, { original: 'Привіт' });
    expect(migrateProject(JSON.parse(JSON.stringify(p)))).toEqual(p);
  });
});

describe('ripple, slip, automation editing', () => {
  const setup = () => {
    const p = createProject('r'); const a = E.addTrack(p, 'A'), b = E.addTrack(p, 'B');
    const m = media(48000 * 10); E.addMedia(p, m);
    const mk = (tr: string, start: number, src = 0) => E.addClip(p, { trackId: tr, mediaId: m.id, name: 'c', start, srcOffset: src, length: 1000, gainDb: 0, fadeIn: 0, fadeOut: 0, muted: false });
    return { p, a, b, c1: mk(a.id, 0), c2: mk(a.id, 2000), c3: mk(a.id, 5000), d1: mk(b.id, 5000, 100) };
  };
  it('ripple delete closes the gap on the same track only', () => {
    const { p, c1, c2, c3, d1 } = setup();
    expect(E.rippleDelete(p, c1.id)).toBe(2);
    expect(p.clips.find(c => c.id === c2.id)!.start).toBe(1000);
    expect(p.clips.find(c => c.id === c3.id)!.start).toBe(4000);
    expect(p.clips.find(c => c.id === d1.id)!.start).toBe(5000);
  });
  it('slip shifts source offset within media bounds', () => {
    const { p, d1 } = setup();
    E.slipClip(p, d1.id, 500); expect(d1.srcOffset).toBe(600); expect(d1.start).toBe(5000);
    E.slipClip(p, d1.id, -10000); expect(d1.srcOffset).toBe(0);
    E.slipClip(p, d1.id, 1e9); expect(d1.srcOffset).toBe(48000 * 10 - 1000);
  });
  it('automation points stay sorted and moves are bounded by neighbours', () => {
    const { p, a } = setup();
    E.addAutomationPoint(p, a.id, 1000, 0); E.addAutomationPoint(p, a.id, 3000, -6);
    expect(E.addAutomationPoint(p, a.id, 2000, -3)).toBe(1);
    E.moveAutomationPoint(p, a.id, 1, 5000, -100);
    expect(a.automation![1]).toEqual({ pos: 3000, db: -96 });
    E.deleteAutomationPoint(p, a.id, 0); E.deleteAutomationPoint(p, a.id, 0); E.deleteAutomationPoint(p, a.id, 0);
    expect(a.automation).toBeUndefined();
  });
});
