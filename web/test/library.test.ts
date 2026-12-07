import { describe, it, expect } from 'vitest';
import { checkGlossary, findTerms, mediaUsage, unusedProcessed, removeMedia, matchMissing, loudnessCorrection, retakeRows } from '../src/core/library';
import { createProject, uid, MediaAsset } from '../src/core/model';
import { runQc } from '../src/core/qc';
import * as E from '../src/core/edit';

const media = (source: MediaAsset['source'], parentId?: string): MediaAsset => ({ id: uid(), name: source + '.wav', kind: 'audio', mime: 'audio/wav', size: 10, sampleRate: 48000, channels: 1, frames: 48000, durationSec: 1, source, parentId, createdAt: '', checksum: 'h-' + source });

describe('glossary', () => {
  it('flags translations missing the agreed term (word boundaries, Cyrillic)', () => {
    const p = createProject('g');
    p.glossary = [{ id: '1', source: 'Shinigami', target: 'жнець', note: '' }, { id: '2', source: 'cat', target: 'кіт', note: '' }];
    E.addCue(p, 0, 10, { original: 'The Shinigami arrived.', translation: 'Прийшов бог смерті.' });
    E.addCue(p, 20, 30, { original: 'Shinigami!', approved: 'Жнець!' });
    E.addCue(p, 40, 50, { original: 'concatenate', translation: 'зʼєднати' });
    const issues = checkGlossary(p);
    expect(issues.map(i => i.number)).toEqual([1]);
    expect(findTerms('a cat sat', p.glossary).map(t => t.id)).toEqual(['2']);
    expect(runQc(p).some(i => i.category === 'glossary')).toBe(true);
  });
});

describe('media library', () => {
  it('only unused processed copies are removable; originals refused', () => {
    const p = createProject('m'); const t = E.addTrack(p, 'A');
    const orig = media('recording'), used = media('process', orig.id), unused = media('process', orig.id), orphanOrig = media('import');
    [orig, used, unused, orphanOrig].forEach(m => E.addMedia(p, m));
    E.addClip(p, { trackId: t.id, mediaId: used.id, name: 'c', start: 0, srcOffset: 0, length: 10, gainDb: 0, fadeIn: 0, fadeOut: 0, muted: false });
    expect(unusedProcessed(p).map(m => m.id)).toEqual([unused.id]);
    expect(mediaUsage(p).find(u => u.media.id === orig.id)!.children).toBe(2);
    expect(() => removeMedia(p, [orphanOrig.id])).toThrow(/original/);
    expect(() => removeMedia(p, [used.id])).toThrow(/in use/);
    removeMedia(p, [unused.id]);
    expect(p.media.length).toBe(3);
  });
  it('relinks missing media by checksum then name+size', () => {
    const a = media('import'), b = media('recording');
    const m = matchMissing([a, b], [{ name: 'x.wav', size: 1, checksum: 'h-import' }, { name: 'recording.wav', size: 10 }]);
    expect(m.get(a.id)).toBe(0); expect(m.get(b.id)).toBe(1);
  });
});

describe('loudness + retakes', () => {
  it('computes correction and limiter need', () => {
    expect(loudnessCorrection(-18, -2, -23, -1)).toEqual({ gainDb: -5, predictedTp: -7, needLimiter: false, ceiling: -1.3 });
    expect(loudnessCorrection(-30, -3, -23, -1)!.needLimiter).toBe(true);
    expect(loudnessCorrection(-200, 0, -23, -1)).toBeNull();
  });
  it('retake list excludes approved cues', () => {
    const p = createProject('r');
    E.addCue(p, 0, 10, { original: 'a', status: 'approved' }); E.addCue(p, 20, 30, { original: 'b', status: 'retake', notes: 'too fast' });
    const rows = retakeRows(p);
    expect(rows.length).toBe(2); expect(rows[1][6]).toBe('too fast'); expect(rows[1][5]).toBe('not recorded');
  });
});
