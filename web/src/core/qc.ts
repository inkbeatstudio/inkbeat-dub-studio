// Quality control: project-level checks producing reviewable issues.
import { Project, byId, cueText } from './model';
import { checkSubtitles } from './subtitles';
import { checkGlossary } from './library';

export type Severity = 'error' | 'warning' | 'info';
export interface QcIssue {
  id: string; severity: Severity; category: string; message: string;
  pos?: number; cueId?: string; clipId?: string; trackId?: string; fix?: string;
}

export interface LoudnessProfile { id: string; name: string; targetLufs: number; tolerance: number; maxTruePeak: number; note: string }
// Targets are commonly published values; verify against the delivery spec you
// actually receive. EBU R128: -23 LUFS integrated, max -1 dBTP.
export const LOUDNESS_PROFILES: LoudnessProfile[] = [
  { id: 'ebu-r128', name: 'Broadcast EBU R128', targetLufs: -23, tolerance: 0.5, maxTruePeak: -1, note: 'EBU R128 (2020): -23 LUFS ±0.5 LU, ≤ -1 dBTP' },
  { id: 'atsc-a85', name: 'Broadcast ATSC A/85', targetLufs: -24, tolerance: 2, maxTruePeak: -2, note: 'ATSC A/85: -24 LKFS ±2' },
  { id: 'streaming', name: 'Streaming (generic)', targetLufs: -14, tolerance: 1, maxTruePeak: -1, note: 'Common streaming normalization target; platform specs vary' },
  { id: 'podcast', name: 'Podcast', targetLufs: -16, tolerance: 1, maxTruePeak: -1, note: 'Common podcast target; verify with platform' },
  { id: 'education', name: 'Education / e-learning', targetLufs: -18, tolerance: 2, maxTruePeak: -1, note: 'Internal guideline, not a standard' },
];

export interface MixAnalysis { integratedLufs: number; truePeakDb: number; peakDb: number; lra: number; clippedSamples: number; durationSec: number }
export interface ClipAnalysis { clipId: string; peakDb: number; clippedSamples: number; noiseFloorDb: number; rmsDb: number }

export function runQc(p: Project, opts: { mix?: MixAnalysis; clips?: ClipAnalysis[]; expectedDurationSec?: number } = {}): QcIssue[] {
  const out: QcIssue[] = [];
  let k = 0;
  const add = (i: Omit<QcIssue, 'id'>) => out.push({ id: `qc${++k}`, ...i });
  const r = p.sampleRate;

  for (const c of p.cues) {
    const takes = p.takes.filter(t => t.cueId === c.id);
    const label = `Cue ${String(c.number).padStart(3, '0')}`;
    if (!cueText(c).trim()) add({ severity: 'warning', category: 'script', message: `${label}: no text`, pos: c.start, cueId: c.id, fix: 'Add original or translated text' });
    if (!c.approved.trim()) add({ severity: 'info', category: 'translation', message: `${label}: approved text missing`, pos: c.start, cueId: c.id, fix: 'Approve the adapted line' });
    if (!takes.length) add({ severity: 'error', category: 'takes', message: `${label}: no takes recorded`, pos: c.start, cueId: c.id, fix: 'Record or import a take' });
    else if (c.status !== 'approved') add({ severity: 'warning', category: 'takes', message: `${label}: take not approved`, pos: c.start, cueId: c.id, fix: 'Review and approve a take' });
    if (c.status === 'retake') add({ severity: 'warning', category: 'takes', message: `${label}: marked for retake`, pos: c.start, cueId: c.id });
    if (!c.characterId) add({ severity: 'info', category: 'script', message: `${label}: no character assigned`, pos: c.start, cueId: c.id });
    const sel = takes.find(t => t.id === c.selectedTakeId);
    const clip = sel?.clipId ? byId(p.clips, sel.clipId) : undefined;
    if (clip) {
      const clipEnd = clip.start + clip.length;
      if (clip.start > c.end || clipEnd < c.start) add({ severity: 'warning', category: 'sync', message: `${label}: selected take does not overlap the cue`, pos: c.start, cueId: c.id, clipId: clip.id });
    }
  }
  // Same-character overlapping cues
  const sorted = [...p.cues].sort((a, b) => a.start - b.start);
  for (let i = 0; i < sorted.length; i++) for (let j = i + 1; j < sorted.length && sorted[j].start < sorted[i].end; j++) {
    if (sorted[i].characterId && sorted[i].characterId === sorted[j].characterId)
      add({ severity: 'warning', category: 'script', message: `Cues ${sorted[i].number} and ${sorted[j].number} overlap for the same character`, pos: sorted[j].start, cueId: sorted[j].id });
  }
  // Clips: missing media, fades, analysis
  const mediaIds = new Set(p.media.map(m => m.id));
  for (const c of p.clips) {
    if (!mediaIds.has(c.mediaId)) add({ severity: 'error', category: 'media', message: `Clip "${c.name}": media missing (relink required)`, pos: c.start, clipId: c.id, trackId: c.trackId });
    if (!c.muted && c.fadeIn === 0 && c.srcOffset > 0) add({ severity: 'info', category: 'edits', message: `Clip "${c.name}": hard cut at start (no fade-in)`, pos: c.start, clipId: c.id, fix: 'Add a short fade-in' });
  }
  for (const a of opts.clips ?? []) {
    const c = byId(p.clips, a.clipId);
    if (!c) continue;
    if (a.clippedSamples > 0) add({ severity: 'error', category: 'level', message: `Clip "${c.name}": ${a.clippedSamples} clipped samples`, pos: c.start, clipId: c.id, fix: 'Re-record at lower input gain' });
    if (a.noiseFloorDb > -50) add({ severity: 'warning', category: 'noise', message: `Clip "${c.name}": high noise floor ${a.noiseFloorDb.toFixed(1)} dBFS`, pos: c.start, clipId: c.id, fix: 'Try Denoise or the Noisy Room preset' });
    if (a.peakDb < -30) add({ severity: 'warning', category: 'level', message: `Clip "${c.name}": very low level (peak ${a.peakDb.toFixed(1)} dBFS)`, pos: c.start, clipId: c.id });
  }
  for (const g of checkGlossary(p)) add({ severity: 'warning', category: 'glossary', message: `Cue ${String(g.number).padStart(3, '0')}: ${g.message}`, pos: byId(p.cues, g.cueId)?.start, cueId: g.cueId, fix: 'Edit the adapted/approved line' });
  // Subtitles
  for (const s of checkSubtitles(p.subtitles, r)) {
    const sub = byId(p.subtitles, s.cueId);
    add({ severity: s.severity, category: 'subtitles', message: `Subtitle: ${s.message}`, pos: sub?.start });
  }
  // Mix loudness
  if (opts.mix) {
    const prof = LOUDNESS_PROFILES.find(x => x.id === p.settings.loudnessProfile) ?? LOUDNESS_PROFILES[0];
    const m = opts.mix;
    if (m.integratedLufs > -199 && Math.abs(m.integratedLufs - prof.targetLufs) > prof.tolerance)
      add({ severity: 'warning', category: 'loudness', message: `Integrated ${m.integratedLufs.toFixed(1)} LUFS vs target ${prof.targetLufs} ±${prof.tolerance} (${prof.name})`, fix: `Adjust master gain by ${(prof.targetLufs - m.integratedLufs).toFixed(1)} dB` });
    if (m.truePeakDb > prof.maxTruePeak) add({ severity: 'error', category: 'loudness', message: `True peak ${m.truePeakDb.toFixed(2)} dBTP exceeds ${prof.maxTruePeak} dBTP`, fix: 'Enable master limiter' });
    if (m.clippedSamples > 0) add({ severity: 'error', category: 'level', message: `Mix has ${m.clippedSamples} samples at full scale` });
    if (opts.expectedDurationSec && Math.abs(m.durationSec - opts.expectedDurationSec) > 1 / r)
      add({ severity: 'error', category: 'render', message: `Render duration ${m.durationSec.toFixed(6)} s differs from timeline ${opts.expectedDurationSec.toFixed(6)} s` });
  }
  if (p.video && !mediaIds.has(p.video.mediaId)) add({ severity: 'error', category: 'media', message: 'Video reference missing' });
  if (p.sampleRate !== 48000) add({ severity: 'info', category: 'format', message: `Project rate ${p.sampleRate} Hz (48 kHz is the video standard)` });
  return out.sort((a, b) => ({ error: 0, warning: 1, info: 2 }[a.severity] - { error: 0, warning: 1, info: 2 }[b.severity]) || (a.pos ?? 0) - (b.pos ?? 0));
}
