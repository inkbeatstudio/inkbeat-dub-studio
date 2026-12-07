// Action Builder: declarative macros (no arbitrary code). A macro is a list of
// typed steps applied to a scope of clips. planMacro() is a pure dry-run used
// for preview and tests; execution lives in app/macros.ts and commits all
// changes as ONE undo step.
import { Project, Clip, byId, ID } from './model';
import { FX_PRESETS } from '../engine/fxparams';

export type MacroStep =
  | { type: 'dehum'; f0: 50 | 60 }
  | { type: 'declick'; threshold: number }
  | { type: 'denoise'; noiseMs: number; reductionDb: number }
  | { type: 'fit-to-cue' }
  | { type: 'dereverb'; rt60: number; reductionDb: number }
  | { type: 'match-eq' }
  | { type: 'normalize'; peakDb: number }
  | { type: 'preset'; presetId: string }
  | { type: 'qc' };

export type MacroScope = 'selected-clip' | 'cue-takes' | 'selected-takes' | 'dialogue-clips';
export interface Macro { id: string; name: string; scope: MacroScope; steps: MacroStep[]; builtin?: boolean }

export const STEP_LABELS: Record<MacroStep['type'], string> = {
  dehum: 'Dehum', declick: 'Declick', dereverb: 'Dereverb', 'match-eq': 'Match EQ to original', denoise: 'Denoise', 'fit-to-cue': 'Fit to cue', normalize: 'Normalize', preset: 'FX preset on track', qc: 'Run QC',
};

export const BUILTIN_MACROS: Macro[] = [
  { id: 'clean-take', name: 'Clean dialogue take', scope: 'cue-takes', builtin: true, steps: [{ type: 'dehum', f0: 50 }, { type: 'declick', threshold: 6 }, { type: 'normalize', peakDb: -1 }] },
  { id: 'phone-repair', name: 'Smartphone recording repair', scope: 'selected-clip', builtin: true, steps: [{ type: 'declick', threshold: 6 }, { type: 'denoise', noiseMs: 400, reductionDb: 15 }, { type: 'preset', presetId: 'smartphone-repair' }, { type: 'normalize', peakDb: -1 }] },
  { id: 'fit-all', name: 'Fit selected takes to cues', scope: 'selected-takes', builtin: true, steps: [{ type: 'fit-to-cue' }] },
  { id: 'match-room', name: 'Match takes to original (dereverb + match EQ)', scope: 'selected-takes', builtin: true, steps: [{ type: 'dereverb', rt60: 0.6, reductionDb: 10 }, { type: 'match-eq' }, { type: 'normalize', peakDb: -1 }] },
  { id: 'deliver-check', name: 'Normalize all selected takes + QC', scope: 'selected-takes', builtin: true, steps: [{ type: 'normalize', peakDb: -1 }, { type: 'qc' }] },
];

export function validateStep(s: MacroStep): string | null {
  switch (s.type) {
    case 'dehum': return s.f0 === 50 || s.f0 === 60 ? null : 'Hum frequency must be 50 or 60 Hz';
    case 'declick': return s.threshold >= 2 && s.threshold <= 50 ? null : 'Declick threshold must be 2–50';
    case 'denoise': return s.noiseMs >= 50 && s.reductionDb >= 3 && s.reductionDb <= 40 ? null : 'Denoise: noise ≥ 50 ms, reduction 3–40 dB';
    case 'normalize': return s.peakDb <= 0 && s.peakDb >= -30 ? null : 'Normalize target must be −30…0 dBFS';
    case 'preset': return FX_PRESETS.some(p => p.id === s.presetId) ? null : `Unknown preset ${s.presetId}`;
    case 'dereverb': return s.rt60 >= 0.1 && s.rt60 <= 5 && s.reductionDb >= 3 && s.reductionDb <= 30 ? null : 'Dereverb: RT60 0.1–5 s, reduction 3–30 dB';
    case 'fit-to-cue': case 'qc': case 'match-eq': return null;
  }
  return 'Unknown step';
}

export function scopeClips(p: Project, scope: MacroScope, sel: { clipId?: ID; cueId?: ID }): Clip[] {
  switch (scope) {
    case 'selected-clip': { const c = byId(p.clips, sel.clipId); return c ? [c] : []; }
    case 'cue-takes': return p.takes.filter(t => t.cueId === sel.cueId && t.clipId).map(t => byId(p.clips, t.clipId)!).filter(Boolean);
    case 'selected-takes': return p.cues.map(c => byId(p.takes, c.selectedTakeId)).filter(t => t?.clipId).map(t => byId(p.clips, t!.clipId)!).filter(Boolean);
    case 'dialogue-clips': { const d = new Set(p.tracks.filter(t => t.kind === 'dialogue').map(t => t.id)); return p.clips.filter(c => d.has(c.trackId) && !c.muted); }
  }
}

export interface MacroPlan { targets: { clipId: string; name: string; trackId: string; issues: string[] }[]; steps: string[]; errors: string[]; audioSteps: number }

export function planMacro(p: Project, m: Macro, sel: { clipId?: ID; cueId?: ID }): MacroPlan {
  const errors = m.steps.map(validateStep).filter((x): x is string => !!x);
  if (!m.steps.length) errors.push('Macro has no steps');
  const clips = scopeClips(p, m.scope, sel);
  if (!clips.length && m.steps.some(s => s.type !== 'qc')) errors.push('No clips in scope');
  const targets = clips.map(c => {
    const issues: string[] = [];
    if (byId(p.tracks, c.trackId)?.locked) issues.push('track locked');
    if (!byId(p.media, c.mediaId)) issues.push('media missing');
    if (m.steps.some(s => s.type === 'fit-to-cue') && !p.takes.some(t => t.clipId === c.id)) issues.push('not a take (fit-to-cue skipped)');
    return { clipId: c.id, name: c.name, trackId: c.trackId, issues };
  });
  const steps = m.steps.map(s => {
    switch (s.type) {
      case 'dehum': return `Dehum ${s.f0} Hz ×8 harmonics`;
      case 'declick': return `Declick (threshold ${s.threshold}×)`;
      case 'denoise': return `Denoise (profile ${s.noiseMs} ms, −${s.reductionDb} dB max)`;
      case 'fit-to-cue': return 'Time-stretch take to cue duration (0.75–1.33×)';
      case 'dereverb': return `Dereverb (RT60 ${s.rt60} s, −${s.reductionDb} dB max)`;
      case 'match-eq': return 'Match EQ to the Original track under the cue';
      case 'normalize': return `Clip gain → peak ${s.peakDb} dBFS (non-destructive)`;
      case 'preset': return `Apply preset “${FX_PRESETS.find(x => x.id === s.presetId)?.name ?? s.presetId}” to target tracks`;
      case 'qc': return 'Run project QC';
    }
  });
  return { targets, steps, errors, audioSteps: m.steps.filter(s => ['dehum', 'declick', 'denoise', 'fit-to-cue', 'dereverb', 'match-eq'].includes(s.type)).length };
}
