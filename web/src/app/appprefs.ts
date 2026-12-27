/** App-wide preferences (not tied to a project), kept in localStorage. */
import type { ProjectSettings } from '../core/model';

export interface NewProjectDefaults {
  preRollMs: number; postRollMs: number; beeps: boolean; countdown: boolean;
  loudnessProfile: ProjectSettings['loudnessProfile']; normalizeExport: boolean; recordFormat: ProjectSettings['recordFormat'];
}
export interface AppPrefs {
  /** Where speech recognition / translation run: auto = video card when available. */
  mlDevice: 'auto' | 'gpu' | 'cpu';
  /** Default speech-recognition accuracy: auto = by device class. */
  asrModel: 'auto' | 'whisper-tiny' | 'whisper-base' | 'whisper-small';
  /** Translate English lines to Ukrainian right after recognising them. */
  translateAfterAsr: boolean;
  /** Start the automatic analysis as soon as a video is added. */
  autoAnalyse: boolean;
  newProject: NewProjectDefaults;
}
export const DEFAULT_APP_PREFS: AppPrefs = {
  mlDevice: 'auto', asrModel: 'auto', translateAfterAsr: true, autoAnalyse: true,
  newProject: { preRollMs: 2000, postRollMs: 1000, beeps: true, countdown: true, loudnessProfile: 'ebu-r128', normalizeExport: true, recordFormat: 'wav24' },
};
const KEY = 'inkbeat.appPrefs';

export function mergePrefs(raw: unknown): AppPrefs {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<AppPrefs>;
  return { ...DEFAULT_APP_PREFS, ...r, newProject: { ...DEFAULT_APP_PREFS.newProject, ...(r.newProject ?? {}) } };
}
let prefs: AppPrefs = (() => { try { return mergePrefs(JSON.parse(localStorage.getItem(KEY) || '{}')); } catch { return mergePrefs({}); } })();
const listeners = new Set<(p: AppPrefs) => void>();
export const getAppPrefs = () => prefs;
export function setAppPrefs(patch: Partial<AppPrefs>) {
  prefs = mergePrefs({ ...prefs, ...patch, newProject: { ...prefs.newProject, ...(patch.newProject ?? {}) } });
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* private mode */ }
  for (const l of listeners) l(prefs);
}
export function onAppPrefs(cb: (p: AppPrefs) => void) { listeners.add(cb); return () => { listeners.delete(cb); }; }
export function resetAppPrefs() { setAppPrefs(JSON.parse(JSON.stringify(DEFAULT_APP_PREFS))); }

/** Apply the defaults to a freshly created project's settings. */
export function applyNewProjectDefaults(s: ProjectSettings, d: NewProjectDefaults = prefs.newProject) {
  s.preRollMs = d.preRollMs; s.postRollMs = d.postRollMs; s.beeps = d.beeps; s.countdown = d.countdown;
  s.loudnessProfile = d.loudnessProfile; s.normalizeExport = d.normalizeExport; s.recordFormat = d.recordFormat;
}
