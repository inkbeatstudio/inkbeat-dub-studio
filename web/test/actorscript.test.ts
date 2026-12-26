import { describe, it, expect } from 'vitest';
import { createProject } from '../src/core/model';
import * as E from '../src/core/edit';
import { actorScriptHtml, scriptRows, nextToRecord } from '../src/core/actorscript';
import { buildActorPackage } from '../src/core/archive';
import { readZip } from '../src/core/zip';

function demo() {
  const p = createProject('Ep <01>');
  const aki = E.addCharacter(p, 'Aki');
  const mei = E.addCharacter(p, 'Mei');
  E.addCue(p, 0, 48000 * 2, { original: 'We can still change everything.', characterId: aki.id });
  E.addCue(p, 48000 * 3, 48000 * 5, { original: 'Wait', translation: 'Зачекай, я йду з тобою, бо без мене ви точно нічого не встигнете зробити сьогодні', characterId: mei.id });
  E.addCue(p, 48000 * 6, 48000 * 8, { original: 'Now everything depends on us.', characterId: aki.id });
  E.addCue(p, 48000 * 9, 48000 * 11, { original: 'Then let us begin.', characterId: mei.id });
  return { p, aki, mei };
}

describe('actor script', () => {
  it('lists only the character lines with the previous line of another character as context', () => {
    const { p, mei } = demo();
    const rows = scriptRows(p, mei.id);
    expect(rows.map(r => r.cue.number)).toEqual([2, 4]);
    expect(rows[0].before).toEqual({ who: 'Aki', text: 'We can still change everything.' });
    expect(rows[0].text).toMatch(/^Зачекай/);
    expect(rows[0].shortenPct).toBeGreaterThan(0); // long Ukrainian line in a 2 s slot
    expect(rows[1].shortenPct).toBeUndefined();
    expect(rows[0].tcIn).toBe('00:00:03:00');
  });
  it('builds escaped, self-contained HTML', () => {
    const { p, mei } = demo();
    const html = actorScriptHtml(p, mei.id);
    expect(html).toContain('Ep &lt;01&gt;');
    expect(html).not.toMatch(/<script|https?:\/\//);
    expect(html).toContain('@page { size: A4');
    expect((html.match(/<tr/g) ?? []).length).toBe(2);
  });
  it('is part of the actor package', async () => {
    const { p, aki } = demo();
    const f = await readZip(buildActorPackage(p, aki.id, new Map()));
    expect(new TextDecoder().decode(f.get('script.html'))).toContain('Now everything depends on us.');
  });
  it('record-all mode goes to the next unrecorded line of the character and wraps around', () => {
    const { p, aki, mei } = demo();
    expect(nextToRecord(p, 0, mei.id)!.number).toBe(2);
    p.takes.push({ id: 't1', cueId: p.cues[1].id } as any);
    expect(nextToRecord(p, p.cues[1].start, mei.id)!.number).toBe(4);
    expect(nextToRecord(p, p.cues[3].start, mei.id)!.number).toBe(4); // wraps to the first unrecorded
    p.takes.push({ id: 't2', cueId: p.cues[3].id } as any);
    expect(nextToRecord(p, 0, mei.id)).toBeUndefined();
    expect(nextToRecord(p, -1, aki.id)!.number).toBe(1);
    expect(nextToRecord(p, p.cues[0].start)!.number).toBe(3);
  });
});
