import { describe, it, expect } from 'vitest';
import { buildArchive, parseArchive, buildActorPackage, matchReturnedTakes } from '../src/core/archive';
import { createProject } from '../src/core/model';
import { readZip, createZip } from '../src/core/zip';
import * as E from '../src/core/edit';

function demo() {
  const p = createProject('Ep 01');
  const aki = E.addCharacter(p, 'Aki');
  const mei = E.addCharacter(p, 'Mei');
  E.addCue(p, 0, 48000, { original: 'One', characterId: aki.id });
  E.addCue(p, 96000, 144000, { original: 'Two', translation: 'Два', characterId: mei.id });
  p.media.push({ id: 'm1', name: 'take 1.wav', kind: 'audio', mime: 'audio/wav', size: 4, sampleRate: 48000, channels: 1, frames: 1, durationSec: 0, source: 'recording', createdAt: '' });
  p.media.push({ id: 'm2', name: 'gone.wav', kind: 'audio', mime: 'audio/wav', size: 4, sampleRate: 48000, channels: 1, frames: 1, durationSec: 0, source: 'recording', createdAt: '' });
  return { p, aki, mei };
}

describe('archive', () => {
  it('roundtrips project + media and reports missing media', async () => {
    const { p } = demo();
    const z = buildArchive(p, new Map([['m1', new Uint8Array([9, 8, 7, 6])]]));
    const a = await parseArchive(z);
    expect(a.project).toEqual(JSON.parse(JSON.stringify(p)));
    expect(Array.from(a.media.get('m1')!)).toEqual([9, 8, 7, 6]);
    expect(a.missing).toEqual(['m2']);
    expect(a.manifest.files.find(f => f.mediaId === 'm1')!.size).toBe(4);
  });
  it('detects tampering via manifest checksum', async () => {
    const { p } = demo();
    const z = buildArchive(p, new Map([['m1', new Uint8Array([1, 2, 3, 4])]]));
    const files = await readZip(z);
    files.set('media/m1/take 1.wav', new Uint8Array([1, 2, 3, 5]));
    const tampered = createZip([...files].map(([name, data]) => ({ name, data })));
    await expect(parseArchive(tampered)).rejects.toThrow(/Integrity/);
  });
  it('actor package filters by character and returned takes match stable IDs', async () => {
    const { p, mei } = demo();
    const z = buildActorPackage(p, mei.id, new Map());
    const f = await readZip(z);
    const csv = new TextDecoder().decode(f.get('cues.csv'));
    expect(csv.split('\r\n').filter(Boolean).length).toBe(2);
    expect(csv).toContain('Два');
    expect(new TextDecoder().decode(f.get('cues.srt'))).toContain('Mei: Два');
    const cue = p.cues[1];
    const m = matchReturnedTakes(p, [`takes/002_${cue.id}.wav`, 'random.wav']);
    expect(m[0].cueId).toBe(cue.id); expect(m[1].cueId).toBeUndefined();
  });
});
