import { describe, it, expect } from 'vitest';
import { planMacro, BUILTIN_MACROS, validateStep, scopeClips } from '../src/core/macros';
import { createProject, uid } from '../src/core/model';
import * as E from '../src/core/edit';

const mk = () => {
  const p = createProject('m');
  const cue = E.addCue(p, 48000, 96000, { original: 'x' });
  const m = { id: uid(), name: 't.wav', kind: 'audio' as const, mime: 'audio/wav', size: 0, sampleRate: 48000, channels: 1, frames: 96000, durationSec: 2, source: 'recording' as const, createdAt: '' };
  const tk = E.addTake(p, cue.id, m, 0, 0, 'microphone');
  return { p, cue, tk };
};
describe('action builder planning', () => {
  it('builtin macros validate and scope to cue takes', () => {
    const { p, cue, tk } = mk();
    for (const m of BUILTIN_MACROS) for (const s of m.steps) expect(validateStep(s)).toBeNull();
    const plan = planMacro(p, BUILTIN_MACROS[0], { cueId: cue.id });
    expect(plan.errors).toEqual([]);
    expect(plan.targets.map(t => t.clipId)).toEqual([tk.clipId]);
    expect(plan.audioSteps).toBe(2);
    expect(plan.steps[0]).toContain('50 Hz');
  });
  it('reports errors for empty scope, bad params, locked tracks', () => {
    const { p, cue } = mk();
    expect(planMacro(p, { id: 'x', name: 'x', scope: 'selected-clip', steps: [{ type: 'declick', threshold: 6 }] }, {}).errors).toContain('No clips in scope');
    expect(planMacro(p, { id: 'x', name: 'x', scope: 'cue-takes', steps: [{ type: 'normalize', peakDb: 5 }] }, { cueId: cue.id }).errors.length).toBe(1);
    p.tracks[0].locked = true;
    expect(planMacro(p, BUILTIN_MACROS[0], { cueId: cue.id }).targets[0].issues).toContain('track locked');
    expect(scopeClips(p, 'selected-takes', {}).length).toBe(1);
    expect(scopeClips(p, 'dialogue-clips', {}).length).toBe(1);
  });
});
