import type { ProjectSettings } from '../core/model';

export interface NewProjectDefaults {
  preRollMs: number; postRollMs: number; beeps: boolean; countdown: boolean;
  loudnessProfile: ProjectSettings['loudnessProfile']; normalizeExport: boolean; recordFormat: ProjectSettings['recordFormat'];
}
export interface AppPrefs {
  mlDevice: 'auto' | 'gpu' | 'cpu';
  /** Speech recognition engine in the desktop app: auto = native whisper.cpp when installed, else built-in. */
  asrEngine: 'auto' | 'wasm';
  asrModel: 'auto' | 'whisper-tiny' | 'whisper-base' | 'whisper-small';
  translateAfterAsr: boolean;
  autoAnalyse: boolean;
  autoText: boolean;
  autoVoices: boolean;
  newProject: NewProjectDefaults;
}
export const DEFAULT_APP_PREFS: AppPrefs = {
  mlDevice: 'auto', asrEngine: 'auto', asrModel: 'auto', translateAfterAsr: true, autoAnalyse: true, autoText: true, autoVoices: true,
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
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { }
  for (const l of listeners) l(prefs);
}
export function onAppPrefs(cb: (p: AppPrefs) => void) { listeners.add(cb); return () => { listeners.delete(cb); }; }
export function resetAppPrefs() { setAppPrefs(JSON.parse(JSON.stringify(DEFAULT_APP_PREFS))); }

export function applyNewProjectDefaults(s: ProjectSettings, d: NewProjectDefaults = prefs.newProject) {
  s.preRollMs = d.preRollMs; s.postRollMs = d.postRollMs; s.beeps = d.beeps; s.countdown = d.countdown;
  s.loudnessProfile = d.loudnessProfile; s.normalizeExport = d.normalizeExport; s.recordFormat = d.recordFormat;
}
