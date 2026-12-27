// Application state + actions. UI components subscribe with useStore().
import { useEffect, useState, useRef } from 'preact/hooks';
import { Project, createProject, byId, MediaAsset, uid, ID } from '../core/model';
import { History } from '../core/history';
import * as E from '../core/edit';
import { Store as DB, ProjectIndex, storageEstimate } from '../storage/db';
import { Runtime } from './runtime';
import { buildGraph } from '../engine/graph';
import { importMediaFile, isSubtitleFile, isVideoFile, PeakCache, decodeToPcm } from './media';
import { parseSubtitles } from '../core/subtitles';
import { encodeWav, decodeWav } from '../core/wav';
import { msToSamples } from '../core/time';
import { firstOnset } from '../core/vad';
import { FpsId } from '../core/time';
import { t as tr } from '../ui/i18n';
import { nextToRecord } from '../core/actorscript';

export type Workspace = 'home' | 'projects' | 'analysis' | 'studio' | 'script' | 'timeline' | 'mixer' | 'subtitles' | 'characters' | 'actions' | 'media' | 'qc' | 'export' | 'models' | 'settings' | 'lab' | 'help';
export type Lang = 'uk' | 'en';
export type Theme = 'dark' | 'light' | 'contrast';

export interface Toast { id: number; kind: 'info' | 'ok' | 'warn' | 'error'; text: string }
export interface Selection { clipId?: ID; cueId?: ID; trackId?: ID; subId?: ID; fxTrack?: ID | 'master' }

export interface AppState {
  ready: boolean; bootError?: string;
  project: Project | null; projects: ProjectIndex[];
  workspace: Workspace; lang: Lang; theme: Theme; textScale: number;
  sel: Selection; toasts: Toast[];
  saveState: 'saved' | 'dirty' | 'saving' | 'error'; lastSaved?: string; rev?: number;
  zoom: number; // pixels per second
  scroll: number; // samples at left edge
  mic: { open: boolean; label: string; simulated: boolean; error?: string };
  rec: { active: boolean; cueId?: ID; countdown?: number };
  busy?: string; progress?: number;
  /** Non-blocking background task (automatic analysis): shown in a corner panel, UI stays usable. */
  bgTask?: string;
  /** A file import is running (buttons that would start another one are disabled). */
  importing?: boolean;
  /** Simple mode (few steps, everything automatic) or the full studio with every tool. */
  ui: 'simple' | 'expert';
  /** "Record all lines of a character": after each take the next unrecorded line of this character is selected. */
  recordFor?: string;
  /** Keyboard shortcuts overlay visible. */
  shortcuts?: boolean;
  /** First-run welcome tour visible. */
  tour: boolean;
  /** Settings window: closed, open, or open at a section. */
  settingsOpen?: boolean | string;
  /** Structured progress of the automatic analysis, for the step checklist. */
  steps: AnalysisStep[];
  /** Summary of the last finished automatic analysis (shown on the Home step). */
  lastAuto?: { cues: number; voices: number; scenes: number; regions: number; sec: number; projectId: string };
  storage?: { usage: number; quota: number; persisted: boolean } | null;
  unfinished: number;
  videoUrl?: string;
  embed: boolean;
  peaksV: number;
  autoEdit: boolean;
  /** Per-track volume automation write mode in the Mixer (touch / latch / write). */
  autoModes?: Record<string, import('../core/autowrite').AutoMode>;
}

export type StepId = 'import' | 'decode' | 'speech' | 'voices' | 'scenes' | 'cues';
export interface AnalysisStep { id: StepId; state: 'wait' | 'run' | 'done' | 'skip' | 'error'; f?: number; note?: string }

type L = () => void;
class AppStore {
  state: AppState;
  private ls = new Set<L>();
  constructor(s: AppState) { this.state = s; }
  set(p: Partial<AppState>) { this.state = { ...this.state, ...p }; for (const l of this.ls) l(); }
  subscribe(l: L) { this.ls.add(l); return () => { this.ls.delete(l); }; }
}

const params = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
const savedPrefs = (() => { try { return JSON.parse(localStorage.getItem('inkbeat.prefs') || '{}'); } catch { return {}; } })();

export const store = new AppStore({
  ready: false, project: null, projects: [], workspace: 'projects',
  lang: (params.get('lang') as Lang) || savedPrefs.lang || 'uk', theme: (params.get('theme') as Theme) || savedPrefs.theme || 'dark',
  textScale: Number(params.get('scale')) || savedPrefs.textScale || 1,
  sel: {}, toasts: [], saveState: 'saved', zoom: 80, scroll: 0,
  mic: { open: false, label: '', simulated: false }, rec: { active: false }, unfinished: 0, embed: params.has('embed'), peaksV: 0, autoEdit: false,
  ui: (params.get('ui') as 'simple' | 'expert') || (params.has('ws') || params.has('embed') ? 'expert' : savedPrefs.ui || 'simple'),
  tour: !savedPrefs.toured && params.get('tour') !== '0' && !params.has('ws') && !params.has('embed') && !params.has('ui'),
  steps: [],
});
if (store.state.ui === 'simple' && !params.has('ws')) store.state.workspace = 'home';

export function setStep(id: StepId, state: AnalysisStep['state'], f?: number, note?: string) {
  const steps = store.state.steps.map(x => x.id === id ? { ...x, state, f, note: note ?? x.note } : x);
  store.set({ steps });
}
export function setUi(ui: 'simple' | 'expert') {
  const ws = store.state.workspace;
  const simpleWs: Workspace[] = ['home', 'studio', 'export'];
  store.set({ ui, workspace: ui === 'simple' ? (simpleWs.includes(ws) ? ws : 'home') : (ws === 'home' ? (store.state.project ? 'studio' : 'projects') : ws) });
  savePrefs();
}
export function finishTour() { store.set({ tour: false }); toured = true; savePrefs(); }
let toured = !!savedPrefs.toured;

export function useStore<T>(sel: (s: AppState) => T): T {
  const [, force] = useState(0);
  const ref = useRef<T>(sel(store.state));
  ref.current = sel(store.state);
  useEffect(() => store.subscribe(() => { const v = sel(store.state); if (!Object.is(v, ref.current)) force(x => x + 1); }), []);
  return ref.current;
}

export const runtime = new Runtime(48000);
export const peaks = new PeakCache(() => runtime.wasm);
export function computePeaks(id: string, chs: Float32Array[]) { peaks.compute(id, chs); store.set({ peaksV: store.state.peaksV + 1 }); }
let db: DB | null = null;
let history: History | null = null;
const videoUrls = new Map<string, string>();

export function savePrefs() {
  const { lang, theme, textScale, ui } = store.state;
  try { localStorage.setItem('inkbeat.prefs', JSON.stringify({ lang, theme, textScale, ui, toured })); } catch { /* private mode */ }
}

export function closeToast(id: number) { store.set({ toasts: store.state.toasts.filter(x => x.id !== id) }); }
let toastId = 0;
export function toast(text: string, kind: Toast['kind'] = 'info', ms = 4500) {
  const t = { id: ++toastId, kind, text: tr(text) };
  store.set({ toasts: [...store.state.toasts, t].slice(-5) });
  setTimeout(() => store.set({ toasts: store.state.toasts.filter(x => x.id !== t.id) }), ms);
}

// ---- boot ----------------------------------------------------------------
export async function boot() {
  try {
    await runtime.loadWasm();
    db = await DB.open();
    runtime.onError = m => toast('Engine: ' + m, 'error');
    store.set({ ready: true, projects: await db.listProjects(), unfinished: (await db.unfinishedSessions()).length, storage: await storageEstimate() });
    const pol = await db.kvGet<any>('policy'); if (pol) (await import('./autoprep')).setPolicy(pol);
    const last = await db.kvGet<string>('lastProject');
    const want = params.get('project');
    if (params.has('demo')) await loadDemo();
    else if (want || last) { try { await openProject((want || last)!); } catch { /* deleted */ } }
  } catch (e) {
    store.set({ ready: true, bootError: String((e as Error).message ?? e) });
  }
}

// ---- projects ------------------------------------------------------------
function setProject(p: Project, keepHistory = false) {
  if (!keepHistory || !history) history = new History(p); else history.reset(p);
  store.set({ project: p });
  syncGraph();
  db?.kvSet('lastProject', p.id).catch(() => {});
}

export async function newProject(name: string, fps: FpsId = '25', template = 'film') {
  const p = createProject(name || 'Untitled', fps);
  const { applyTemplate } = await import('../core/templates');
  const { applyNewProjectDefaults } = await import('./appprefs');
  applyNewProjectDefaults(p.settings);
  p.settings = applyTemplate(p.settings, template);
  setProject(p);
  await saveNow();
  store.set({ workspace: store.state.ui === 'simple' ? 'home' : 'studio', sel: {}, lastAuto: undefined, steps: [] });
  await refreshProjects();
}

export async function refreshProjects() { if (db) store.set({ projects: await db.listProjects(), storage: await storageEstimate() }); }

export async function openProject(id: string) {
  if (!db) return;
  store.set({ busy: 'Opening project…' });
  try {
    const { project, rev, recoveredFrom } = await db.loadProject(id);
    for (const id2 of [...runtime.pcm.keys()]) runtime.dropPcm(id2);
    setProject(project);
    store.set({ rev, saveState: 'saved', workspace: store.state.workspace === 'projects' ? 'studio' : store.state.workspace, sel: {} });
    if (recoveredFrom) toast(`Latest revision ${recoveredFrom} was damaged; opened revision ${rev}.`, 'warn', 9000);
    await db.kvSet('lastProject', id);
    await loadProjectMedia(project);
  } finally { store.set({ busy: undefined }); }
}

async function loadProjectMedia(p: Project) {
  if (!db) return;
  let missing = 0;
  for (const m of p.media) {
    const blob = await db.getMedia(m.id);
    if (!blob) { missing++; continue; }
    if (m.kind === 'video') {
      const url = URL.createObjectURL(blob); videoUrls.set(m.id, url);
      if (p.video?.mediaId === m.id) store.set({ videoUrl: url });
    }
    if (m.frames > 0 && (m.kind === 'audio' || p.video?.audioMode === 'engine')) {
      try {
        const buf = await blob.arrayBuffer();
        const dec = await decodeToPcm(buf, p.sampleRate);
        runtime.setPcm(m.id, dec.channels); computePeaks(m.id, dec.channels);
      } catch (e) { toast(`Cannot decode ${m.name}: ${(e as Error).message}`, 'error'); }
    }
  }
  syncGraph();
  if (missing) toast(`${missing} media file(s) missing from browser storage — relink by re-importing.`, 'warn', 8000);
}

export async function deleteProject(id: string) {
  if (!db) return;
  const isOpen = store.state.project?.id === id;
  let mediaIds: string[] = [];
  try { mediaIds = (await db.loadProject(id)).project.media.map(m => m.id); } catch { /* ignore */ }
  await db.deleteProject(id, mediaIds);
  if (isOpen) { store.set({ project: null, workspace: 'projects', videoUrl: undefined }); history = null; }
  await refreshProjects();
}

export async function restoreRevision(rev: number) {
  const p = store.state.project; if (!db || !p) return;
  const old = await db.loadRevision(p.id, rev);
  edit(`Restore revision ${rev}`, d => { Object.assign(d, old, { id: d.id }); });
  toast(`Restored revision ${rev} (as a new revision — nothing deleted).`, 'ok');
}

// ---- editing ---------------------------------------------------------------
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let graphQueued = false;

export function syncGraph() {
  if (graphQueued) return;
  graphQueued = true;
  queueMicrotask(() => {
    graphQueued = false;
    const p = store.state.project;
    if (!p) return;
    runtime.setGraph(buildGraph(p));
    const v = p.video;
    runtime.videoOffset = v?.offset ?? 0;
  });
}

export function edit(label: string, fn: (d: Project) => void, coalesce?: string): boolean {
  if (!history) return false;
  try {
    const p = history.apply(label, fn, coalesce);
    store.set({ project: p, saveState: 'dirty' });
    syncGraph();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 700);
    return true;
  } catch (e) {
    toast((e as Error).message, 'error');
    return false;
  }
}
export function undo() { const p = history?.undo(); if (p) { store.set({ project: p, saveState: 'dirty' }); syncGraph(); clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 700); } }
export function redo() { const p = history?.redo(); if (p) { store.set({ project: p, saveState: 'dirty' }); syncGraph(); clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 700); } }
export const historyInfo = () => ({ canUndo: !!history?.canUndo, canRedo: !!history?.canRedo, undoLabel: history?.undoLabel, redoLabel: history?.redoLabel });

export async function saveNow() {
  const p = store.state.project;
  if (!db || !p) return;
  store.set({ saveState: 'saving' });
  try {
    const rev = await db.saveProject(p);
    store.set({ saveState: 'saved', rev, lastSaved: new Date().toLocaleTimeString() });
  } catch (e) {
    store.set({ saveState: 'error' });
    const msg = (e as Error).name === 'QuotaExceededError' ? 'Browser storage is full — export a project archive and free space.' : 'Save failed: ' + (e as Error).message;
    toast(msg, 'error', 10000);
  }
}

// ---- media import ----------------------------------------------------------
/** Files used in this session (also when they could not be copied into app storage). */
const sessionBlobs = new Map<string, Blob>();
export async function getMediaBlob(id: string): Promise<Blob | undefined> {
  return sessionBlobs.get(id) ?? (db ? (await db.getMedia(id).catch(() => undefined)) ?? undefined : undefined);
}
/** Copy the file into app storage so the project reopens on its own. When the disk/quota is full the
 *  import still works for this session; the user relinks the file next time instead of losing it. */
export async function storeMedia(asset: MediaAsset, blob: Blob): Promise<boolean> {
  sessionBlobs.set(asset.id, blob);
  if (!db) return false;
  try { await db.putMedia(asset.id, blob); return true; }
  catch (e) {
    console.warn('media not stored', asset.name, e);
    toast(`${asset.name}: ${tr('not enough space to keep a copy in the app — it works now; next time open the file again (Media → Relink).')}`, 'warn', 12000);
    return false;
  }
}

/** Import files; with no project open, a project named after the (first) video is created first,
 *  so a new user only has to drop a video. Video/subtitle files are ordered so subtitles attach to it. */
export async function importFiles(files: File[]) {
  if (!files.length) return;
  if (!store.state.project) {
    const main = files.find(isVideoFile) ?? files.find(f => !isSubtitleFile(f)) ?? files[0];
    await newProject(main.name.replace(/\.[^.]+$/, '').slice(0, 80) || tr('Untitled'));
  }
  const p = store.state.project!;
  files = [...files].sort((a, b) => Number(isSubtitleFile(a)) - Number(isSubtitleFile(b)));
  let importedVideo = false;
  for (const f of files) {
    try {
      if (isSubtitleFile(f)) { await importSubtitleText(await f.text(), f.name); continue; }
      // Non-blocking: progress is shown in the step list / corner panel, the UI stays usable.
      store.set({ bgTask: `Importing ${f.name}…`, steps: [{ id: 'import', state: 'run', note: f.name }], importing: true });
      const im = await importMediaFile(f, p.sampleRate, 'import', stage => store.set({ bgTask: `${stage}: ${f.name}`, steps: [{ id: 'import', state: 'run', note: tr(stage) }] }));
      await storeMedia(im.asset, im.blob);
      if (im.pcm) { runtime.setPcm(im.asset.id, im.pcm); computePeaks(im.asset.id, im.pcm); }
      if (im.asset.kind === 'video') {
        if (im.videoUrl) videoUrls.set(im.asset.id, im.videoUrl);
        edit(`Import video ${f.name}`, d => {
          E.addMedia(d, im.asset);
          d.video = { mediaId: im.asset.id, offset: 0, audioMode: im.pcm ? 'engine' : 'element' };
          if (im.pcm) {
            let t = d.tracks.find(x => x.kind === 'original');
            if (!t) { t = E.addTrack(d, 'Original', 'original'); d.tracks.unshift(d.tracks.pop()!); }
            d.clips = d.clips.filter(c => c.trackId !== t!.id);
            E.addClip(d, { trackId: t.id, mediaId: im.asset.id, name: f.name, start: 0, srcOffset: 0, length: im.asset.frames, gainDb: 0, fadeIn: 0, fadeOut: 0, muted: false });
          }
        });
        store.set({ videoUrl: im.videoUrl });
        importedVideo = true;
      } else {
        edit(`Import audio ${f.name}`, d => {
          E.addMedia(d, im.asset);
          let t = d.tracks.find(x => x.id === store.state.sel.trackId) ?? d.tracks.find(x => x.kind === 'audio' || x.kind === 'music' || x.kind === 'fx');
          if (!t) t = E.addTrack(d, 'Audio', 'audio');
          E.addClip(d, { trackId: t.id, mediaId: im.asset.id, name: f.name, start: Math.round(runtime.position), srcOffset: 0, length: im.asset.frames, gainDb: 0, fadeIn: 0, fadeOut: 0, muted: false });
        });
      }
      if (im.warning) toast(im.warning, 'warn', 9000); else if (store.state.ui !== 'simple') toast(`Imported ${f.name}`, 'ok');
      setStep('import', 'done');
    } catch (e) {
      console.error('import failed', f.name, e);
      toast(`${f.name}: ${(e as Error).message || (e as Error).name || String(e)}`, 'error', 8000);
      setStep('import', 'error', undefined, (e as Error).message);
    } finally { store.set({ busy: undefined, bgTask: undefined, importing: false }); }
  }
  if (importedVideo && store.state.project?.settings.autoAnalyze !== false && (await import('./appprefs')).getAppPrefs().autoAnalyse) await runAutoPrepare();
}

export async function runAutoPrepare() {
  const { autoPrepare, policy } = await import('./autoprep');
  if (policy.chargingOnly) {
    const { detectDevice } = await import('./device');
    const d = await detectDevice();
    if (d.charging === false) { toast('Automatic analysis postponed: device is not charging (Models → Load policy). Run it from Analysis any time.', 'info', 9000); return; }
  }
  try {
    store.set({ bgTask: 'Auto-preparing project…' });
    const r = await autoPrepare(undefined, s => store.set({ bgTask: s || 'Auto-preparing project…' }));
    store.set({ lastAuto: { cues: store.state.project?.cues.length ?? 0, voices: r.speakers.k, scenes: r.sceneCuts.length, regions: r.speechRegions.length, sec: r.ms / 1000, projectId: store.state.project?.id ?? '' } });
    if (store.state.ui !== 'simple' || store.state.workspace !== 'home') toast(`${tr('Auto-prepare')}: ${r.speechRegions.length} ${tr('speech regions')}, ${r.cuesCreated ? r.cuesCreated + ' ' + tr('cues created') : r.cuesAligned + ' ' + tr('cues aligned')}, ${r.speakers.k} ${tr('voices')}, ${r.sceneCuts.length} ${tr('scene cuts')}`, 'ok', 9000);
    return r;
  } catch (e) {
    store.set({ steps: store.state.steps.map(x => x.state === 'run' || x.state === 'wait' ? { ...x, state: 'skip' } : x) });
    if ((e as Error).name === 'AbortError') toast(tr('Automatic analysis cancelled. Run it again from Analysis any time.'), 'info', 7000);
    else toast('Auto-prepare failed: ' + (e as Error).message, 'error');
  }
  finally { store.set({ bgTask: undefined }); }
}

export async function importSubtitleText(text: string, name = 'subtitles', asCues = true) {
  const p = store.state.project; if (!p) return;
  const r = parseSubtitles(text, p.sampleRate, true);
  if (!r.cues.length) { toast(`${name}: ${r.errors[0] ?? 'no subtitles found'}`, 'error'); return; }
  edit(`Import subtitles ${name}`, d => {
    d.subtitles = r.cues;
    if (asCues) d.cues = d.cues.filter(c => c.origin !== 'vad' || d.takes.some(t => t.cueId === c.id));
    if (asCues) { E.cuesFromSubtitles(d, r.cues, 'original'); for (const c of d.cues) if (c.characterId) E.ensureCharacterTrack(d, c.characterId); }
  });
  toast(`${name}: ${r.cues.length} subtitles (${r.format.toUpperCase()})${r.errors.length ? `, ${r.errors.length} skipped` : ''}`, r.errors.length ? 'warn' : 'ok');
}

export function getVideoUrl(mediaId: string) { return videoUrls.get(mediaId); }

// ---- takes -----------------------------------------------------------------
/** Store PCM as WAV (immutable original) and register it as a take. */
export async function commitTake(cueId: ID, channels: Float32Array[], recordStart: number, input: 'microphone' | 'simulated' | 'import' | 'recovered', latencyMs: number, name?: string): Promise<boolean> {
  const p = store.state.project; if (!p) return false;
  const fmt = p.settings.recordFormat === 'wav16' ? 'pcm16' : p.settings.recordFormat === 'wav32f' ? 'float32' : 'pcm24';
  const cue = byId(p.cues, cueId);
  const bytes = encodeWav(channels, p.sampleRate, fmt, { timeReference: Math.max(0, recordStart), description: `INKBEAT take cue ${cue?.number ?? '?'} ${cueId}` });
  const asset: MediaAsset = {
    id: uid(), name: name ?? `take_${String(cue?.number ?? 0).padStart(3, '0')}_${new Date().toISOString().replace(/[:.]/g, '-')}.wav`, kind: 'audio', mime: 'audio/wav', size: bytes.length,
    sampleRate: p.sampleRate, channels: channels.length, frames: channels[0].length, durationSec: channels[0].length / p.sampleRate,
    source: input === 'recovered' ? 'recovered' : input === 'import' ? 'import' : 'recording', createdAt: new Date().toISOString(),
    note: input === 'simulated' ? 'Simulated input (browser fake capture device)' : undefined,
  };
  await storeMedia(asset, new Blob([bytes as BlobPart], { type: 'audio/wav' }));  // durable before the journal is discarded
  runtime.setPcm(asset.id, channels); computePeaks(asset.id, channels);
  let takeId: string | undefined;
  const ok = edit(`Take for cue ${cue?.number}`, d => { takeId = E.addTake(d, cueId, asset, recordStart, latencyMs, input).id; });
  await saveNow();
  if (ok && takeId && input !== 'recovered') {
    store.set({ bgTask: 'Processing take' });
    try { const { autoProcessTake } = await import('./autoprep'); const log = await autoProcessTake(takeId); if (log.length && store.state.ui !== 'simple') toast(`${tr('Auto-processed')}: ${log.join(', ')}`, 'info', 7000); }
    catch (e) { toast('Auto-process failed (take kept unprocessed): ' + (e as Error).message, 'warn'); }
    try {
      const { assessAndPick } = await import('./autoprep');
      const { issueText } = await import('../ui/takeIssues');
      let q = await assessAndPick(takeId);
      // Speech a little too long/short or off the start: fit it to the line automatically (±15 %, pitch kept).
      let fitNote = '';
      const ap = (await import('./autoprep'));
      if (q && ap.autoProcessSettings(store.state.project!.settings).fit && q.issues.some(i => ['long', 'short', 'late', 'early'].includes(i.code))) {
        const f = await ap.fitTakeToCue(takeId);
        if (f) { q = await assessAndPick(takeId); fitNote = ` · ↔ ${tr('fitted to the line')} ×${f.factor.toFixed(2)}${f.clamped ? ' (' + tr('max') + ')' : ''}`; }
      }
      if (q) {
        const worst = [...q.issues].sort((a, b) => b.severity - a.severity)[0];
        const tk = byId(store.state.project?.takes ?? [], takeId);
        toast(`${tr('Take')} ${tk?.number ?? ''}: ${q.score}/100 · ${worst ? issueText(worst) : tr('fits the line, clean sound')}${fitNote}${q.best && (store.state.project?.takes.filter(x => x.cueId === cueId).length ?? 0) > 1 ? ' · ★ ' + tr('best take so far') : ''}`, q.score >= 80 ? 'ok' : q.score >= 55 ? 'info' : 'warn', 8000);
      }
    } catch (e) { console.warn('take QC failed', e); }
    finally { store.set({ bgTask: undefined }); }
    // Simple mode: move on to the next line that has no take yet (recording is never started by itself).
    const q = store.state.project;
    const forCh = store.state.recordFor && byId(q?.characters ?? [], store.state.recordFor) ? store.state.recordFor : undefined;
    if ((store.state.ui === 'simple' || forCh) && q && cue) {
      const next = nextToRecord(q, cue.start, forCh);
      const name = byId(q.characters, forCh)?.name ?? '';
      if (next) { store.set({ sel: { ...store.state.sel, cueId: next.id } }); seek(Math.max(0, next.start - Math.round(q.settings.preRollMs * q.sampleRate / 1000))); }
      else if (forCh) toast(tr('All lines of {name} are recorded').replace('{name}', name), 'ok', 9000);
      else toast(tr('All lines are recorded! Step 3 saves the finished video.'), 'ok', 9000);
    }
  }
  return ok;
}

export async function importTakeFile(cueId: ID, file: File) {
  const p = store.state.project; if (!p) return;
  const cue = byId(p.cues, cueId); if (!cue) return;
  try {
    const dec = await decodeToPcm(await file.arrayBuffer(), p.sampleRate);
    await commitTake(cueId, dec.channels, cue.start, 'import', 0, file.name);
    toast(`Take imported: ${file.name}`, 'ok');
  } catch (e) { toast(`${file.name}: ${(e as Error).message}`, 'error'); }
}

let journal: { sessionId: string } | null = null;

export async function openMic(deviceId?: string) {
  try {
    const r = await runtime.openMic(deviceId);
    store.set({ mic: { open: true, label: r.label, simulated: r.simulated } });
    return true;
  } catch (e) {
    const msg = (e as Error).name === 'NotAllowedError' ? 'Microphone permission denied' : (e as Error).name === 'NotFoundError' ? 'No microphone found' : (e as Error).message;
    store.set({ mic: { open: false, label: '', simulated: false, error: msg } });
    toast(`${msg}. You can import a WAV as a take instead.`, 'warn', 8000);
    return false;
  }
}

export async function startTake(cueId: ID) {
  const p = store.state.project; if (!p || !db) return;
  const cue = byId(p.cues, cueId); if (!cue) return;
  if (!store.state.mic.open && !(await openMic(await db.kvGet<string>('inputDevice')))) return;
  const s = p.settings;
  const from = Math.max(0, cue.start - msToSamples(s.preRollMs, p.sampleRate));
  const stopAt = cue.end + msToSamples(s.postRollMs, p.sampleRate);
  const sessionId = uid();
  journal = { sessionId };
  await db.beginSession({ sessionId, projectId: p.id, cueId, sampleRate: p.sampleRate, channels: 1, recordStart: from, latencyMs: s.latencyMs, startedAt: new Date().toISOString(), input: store.state.mic.simulated ? 'simulated' : 'microphone', finished: false });
  let seq = 0;
  runtime.onChunk = (_s, data) => { const n = seq++; db!.appendChunk(sessionId, n, data).catch(() => toast('Journal write failed — keep recording short and export soon', 'error')); };
  runtime.onEnded = () => { if (store.state.rec.active) stopTake(); };
  store.set({ rec: { active: true, cueId }, sel: { ...store.state.sel, cueId } });
  try {
    await runtime.startRecording(from, { beepsAt: s.beeps ? cue.start : undefined, stopAt });
  } catch (e) {
    store.set({ rec: { active: false } });
    toast((e as Error).message, 'error');
  }
}

export async function stopTake() {
  const st = store.state.rec;
  if (!st.active || !st.cueId) return;
  store.set({ rec: { active: false } });
  runtime.onEnded = undefined;
  const p = store.state.project!;
  try {
    const r = await runtime.stopRecording();
    if (!r.channels[0]?.length) { toast('Nothing was captured (silent or no input)', 'warn'); return; }
    const ok = await commitTake(st.cueId, r.channels, r.recordStart, store.state.mic.simulated ? 'simulated' : 'microphone', p.settings.latencyMs);
    if (ok && journal) await db!.finishSession(journal.sessionId);
    if (r.clipped > 0) toast(`Input clipped ${r.clipped} samples — lower the input gain`, 'warn', 8000);
    else toast('Take saved', 'ok');
  } catch (e) { toast('Recording failed: ' + (e as Error).message + ' (journal kept for recovery)', 'error', 10000); }
  journal = null;
  store.set({ unfinished: db ? (await db.unfinishedSessions()).length : 0 });
}

export async function recoverSessions() {
  if (!db) return;
  const sessions = await db.unfinishedSessions();
  let n = 0;
  for (const s of sessions) {
    const pcm = await db.readSession(s.sessionId);
    if (!pcm[0]?.length) { await db.finishSession(s.sessionId); continue; }
    if (store.state.project?.id !== s.projectId) {
      try { await openProject(s.projectId); } catch { continue; }
    }
    const p = store.state.project!;
    const cueId = s.cueId && byId(p.cues, s.cueId) ? s.cueId : p.cues[0]?.id;
    if (!cueId) { const bytes = encodeWav(pcm, s.sampleRate, 'pcm24'); (await import('./media')).downloadBytes(bytes, `recovered_${s.sessionId}.wav`, 'audio/wav'); await db.finishSession(s.sessionId); n++; continue; }
    if (await commitTake(cueId, pcm, s.recordStart, 'recovered', s.latencyMs, `recovered_${s.startedAt.replace(/[:.]/g, '-')}.wav`)) { await db.finishSession(s.sessionId); n++; }
  }
  store.set({ unfinished: (await db.unfinishedSessions()).length });
  toast(n ? `Recovered ${n} unfinished take(s)` : 'Nothing to recover', n ? 'ok' : 'info');
}

// ---- transport helpers -------------------------------------------------------
export async function togglePlay() {
  if (store.state.rec.active) { await stopTake(); return; }
  if (runtime.playing) runtime.stop(); else await runtime.play(Math.round(runtime.position));
}
export async function playRange(start: number, end?: number) { await runtime.play(Math.max(0, start), end); }
export function seek(pos: number) { runtime.seek(pos); }

// ---- demo ------------------------------------------------------------------
export async function loadDemo() {
  const p = createProject('DEMO — INKBEAT test episode', '25');
  p.name = 'DEMO — INKBEAT test episode';
  p.settings.autoAnalyze = false;  // demo sets up cues from its SRT first, then auto-prepares (align + scenes)
  setProject(p);
  store.set({ workspace: 'studio', sel: {} });
  try {
    const [vid, srt] = await Promise.all([fetch('fixtures/demo_episode.mp4'), fetch('fixtures/demo_episode.srt')]);
    if (!vid.ok || !srt.ok) throw new Error('fixtures missing');
    const vf = new File([await vid.blob()], 'demo_episode.mp4', { type: 'video/mp4' });
    await importFiles([vf]);
    const text = await srt.text();
    edit('Demo setup', d => {
      const parsed = parseSubtitles(text, d.sampleRate).cues;
      const withSpeakers = parsed.map(c => { const m = /^([A-Z][a-z]+):\s*(.*)$/s.exec(c.text); return m ? { ...c, speaker: m[1], text: m[2] } : c; });
      d.subtitles = withSpeakers;
      E.cuesFromSubtitles(d, withSpeakers, 'original');
      const tr: Record<string, string> = { 'We can still change everything.': 'Ми ще можемо все змінити.', 'Wait, I am coming with you.': 'Зачекай, я йду з тобою.', 'Now everything depends on us.': 'Тепер усе залежить від нас.', 'Then let us begin.': 'Тоді почнімо.' };
      for (const c of d.cues) c.translation = tr[c.original] ?? '';
      const aki = d.characters.find(c => c.name === 'Aki'); if (aki) { aki.actor = 'Actor A'; aki.voice = 'Young, determined'; }
      const mei = d.characters.find(c => c.name === 'Mei'); if (mei) { mei.actor = 'Actor B'; mei.voice = 'Calm, warm'; mei.color = '#6c9bd6'; }
      for (const c of d.cues) E.ensureCharacterTrack(d, c.characterId);
      d.settings.preRollMs = 3500;
      d.settings.autoAnalyze = true;
    });
    await runAutoPrepare();
    toast('Demo project loaded (generated test media, labeled DEMO)', 'ok');
  } catch (e) { toast('Demo fixtures unavailable: ' + (e as Error).message, 'error'); }
  await saveNow();
  await refreshProjects();
}

export async function requestPersistence() {
  if (navigator.storage?.persist) {
    const ok = await navigator.storage.persist();
    toast(ok ? 'Browser granted persistent storage' : 'Browser declined persistent storage — keep archive backups', ok ? 'ok' : 'warn');
    store.set({ storage: await storageEstimate() });
  }
}

export async function setKv(key: string, v: unknown) { await db?.kvSet(key, v); }
export async function getKv<T>(key: string) { return db?.kvGet<T>(key); }
export function getDb() { return db; }

/** Import a ZIP returned by an actor: WAV files named <number>_<cueId>.wav are matched by stable cue ID. */
export async function importActorReturn(file: File) {
  const p = store.state.project; if (!p) return;
  const { readZip } = await import('../core/zip');
  const { matchReturnedTakes } = await import('../core/archive');
  store.set({ busy: 'Importing actor takes…' });
  let ok = 0; const unmatched: string[] = [];
  try {
    const files = await readZip(new Uint8Array(await file.arrayBuffer()));
    const wavs = [...files.keys()].filter(n => /\.wav$/i.test(n));
    for (const m of matchReturnedTakes(p, wavs)) {
      if (!m.cueId) { unmatched.push(m.name); continue; }
      const cue = byId(store.state.project!.cues, m.cueId)!;
      const dec = await decodeToPcm(files.get(m.name)!.slice().buffer, p.sampleRate);
      if (await commitTake(m.cueId, dec.channels, cue.start, 'import', 0, m.name.split('/').pop())) ok++;
    }
    toast(`${ok} take(s) imported${unmatched.length ? `, ${unmatched.length} not matched: ${unmatched.slice(0, 3).join(', ')}` : ''}`, unmatched.length ? 'warn' : 'ok', 9000);
  } catch (e) { toast('Actor package import failed: ' + (e as Error).message, 'error'); }
  finally { store.set({ busy: undefined }); }
}

/** Suggest/apply alignment: move the take clip so its first speech onset lands on the cue start. */
export function alignTake(takeId: ID) {
  const p = store.state.project; if (!p) return;
  const tk = byId(p.takes, takeId); const clip = tk && byId(p.clips, tk.clipId); const cue = tk && byId(p.cues, tk.cueId);
  const pcm = clip && runtime.pcm.get(clip.mediaId);
  if (!tk || !clip || !cue || !pcm) { toast('Take audio not available', 'warn'); return; }
  const seg = pcm[0].subarray(clip.srcOffset, clip.srcOffset + clip.length);
  const onset = firstOnset(seg, p.sampleRate);
  if (onset === null) { toast('No speech onset detected in this take', 'warn'); return; }
  const delta = cue.start - (clip.start + onset);
  if (Math.abs(delta) > 2 * p.sampleRate) { toast(`Onset is ${(delta / p.sampleRate).toFixed(2)} s away from the cue — not applied (check the take)`, 'warn', 8000); return; }
  edit('Align take to cue', d => E.moveClip(d, clip.id, clip.start + delta));
  toast(`Take shifted ${delta >= 0 ? '+' : ''}${(delta / p.sampleRate * 1000).toFixed(0)} ms (energy-based onset; undo with Ctrl+Z)`, 'ok', 7000);
}

export async function importArchiveFile(file: File) {
  const { parseArchive } = await import('../core/archive');
  store.set({ busy: 'Importing archive…' });
  try {
    const a = await parseArchive(new Uint8Array(await file.arrayBuffer()));
    if (!db) throw new Error('Storage unavailable');
    const existing = (await db.listProjects()).find(x => x.id === a.project.id);
    if (existing) { a.project.id = uid(); a.project.name += ' (imported)'; }
    for (const [id, data] of a.media) { const m = byId(a.project.media, id)!; await db.putMedia(id, new Blob([data as BlobPart], { type: m.mime })); }
    await db.saveProject(a.project);
    await refreshProjects();
    await openProject(a.project.id);
    toast(`Archive imported${a.missing.length ? `, ${a.missing.length} media missing` : ''}`, a.missing.length ? 'warn' : 'ok');
  } catch (e) { toast('Archive import failed: ' + (e as Error).message, 'error', 9000); }
  finally { store.set({ busy: undefined }); }
}

export { decodeWav, isVideoFile };
