// Project templates: sensible starting settings per kind of work (all can be changed later).
import type { ProjectSettings } from './model';

export interface ProjectTemplate { id: string; name: string; note: string; settings: Partial<ProjectSettings> }
export const TEMPLATES: ProjectTemplate[] = [
  { id: 'film', name: 'Film / TV series', note: 'EBU R128 loudness (-23 LUFS), 2 s pre-roll with countdown', settings: { loudnessProfile: 'ebu-r128', preRollMs: 2000, postRollMs: 1000, countdown: true, beeps: false } },
  { id: 'cartoon', name: 'Cartoon / anime', note: 'EBU R128, beeps before each line (fast lines), next line after a take', settings: { loudnessProfile: 'ebu-r128', preRollMs: 1500, postRollMs: 600, countdown: true, beeps: true, autoNext: true } },
  { id: 'online', name: 'YouTube / social video', note: 'Streaming loudness (-14 LUFS), short pre-roll', settings: { loudnessProfile: 'streaming', preRollMs: 1200, postRollMs: 600, countdown: true, beeps: false } },
  { id: 'ad', name: 'Advert / promo', note: 'EBU R128, tight timing: 1 s pre-roll, next line after a take', settings: { loudnessProfile: 'ebu-r128', preRollMs: 1000, postRollMs: 400, countdown: true, beeps: true, autoNext: true } },
  { id: 'course', name: 'Course / e-learning', note: 'Education loudness (-18 LUFS), relaxed pre-roll', settings: { loudnessProfile: 'education', preRollMs: 2000, postRollMs: 1200, countdown: true, beeps: false } },
];
export const applyTemplate = (s: ProjectSettings, id: string): ProjectSettings => ({ ...s, ...(TEMPLATES.find(t => t.id === id)?.settings ?? {}) });
