// Update notifications. The app never updates itself silently:
//  - desktop (Electron): electron-updater via the preload bridge; download and
//    install happen only after the user clicks, and never during recording or
//    processing;
//  - Android (Capacitor): GitHub latest release -> open the APK download;
//  - web/launcher: GitHub latest release -> show what to run (git pull).
import { store, runtime } from './store';

declare const __APP_VERSION__: string;
export const APP_VERSION: string = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0';
export const REPO = 'inkbeatstudio/inkbeat-dub-studio';

export type Platform = 'desktop' | 'android' | 'web';
export type UpdateState = 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'none' | 'error';
export interface UpdateStatus { auto?: boolean; manual?: boolean; platform: Platform; current: string; latest?: string; notes?: string; url?: string; apkUrl?: string; state: UpdateState; progress?: number; error?: string; dismissed?: boolean }

export interface DesktopBridge {
  version: string;
  /** macOS (unsigned app): "Update" opens the download page instead of installing in place. */
  manualUpdate?: boolean;
  onUpdate(cb: (e: { type: string; version?: string; notes?: string; percent?: number; message?: string; fallbackUrl?: string }) => void): void;
  check(): Promise<void>; download(): Promise<void>; install(silent?: boolean): Promise<void>;
  modelsInfo?(): Promise<{ dir: string; nextToApp: boolean; bytes: number } | null>;
  openModels?(): Promise<void>;
  modelHost?: string;
}
declare global { interface Window { inkbeatDesktop?: DesktopBridge; Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string } } }

/** Semantic version compare: 1 if a > b, -1 if a < b, 0 if equal ("v" prefix and pre-release tags handled). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => { const [core, pre] = v.trim().replace(/^v/i, '').split('-', 2); return { n: core.split('.').map(x => parseInt(x, 10) || 0), pre: pre ?? '' }; };
  const x = parse(a), y = parse(b);
  for (let i = 0; i < Math.max(x.n.length, y.n.length); i++) { const d = (x.n[i] ?? 0) - (y.n[i] ?? 0); if (d) return d > 0 ? 1 : -1; }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;           // release > pre-release
  if (!y.pre) return -1;
  return x.pre > y.pre ? 1 : -1;
}

export function detectPlatform(): Platform {
  if (typeof window === 'undefined') return 'web';
  if (window.inkbeatDesktop) return 'desktop';
  if (window.Capacitor?.isNativePlatform?.()) return 'android';
  return 'web';
}

/** Work that must not be interrupted by a restart. */
export function busyReason(): string | null {
  const s = store.state;
  if (s.rec.active) return 'Recording in progress';
  if (s.busy) return s.busy;
  if (s.bgTask) return s.bgTask;
  if (s.saveState === 'saving') return 'Saving';
  return null;
}

let status: UpdateStatus = { platform: 'web', current: APP_VERSION, state: 'idle' };
const listeners = new Set<(s: UpdateStatus) => void>();
const set = (p: Partial<UpdateStatus>) => { status = { ...status, ...p }; for (const l of listeners) l(status); };
export const getUpdateStatus = () => status;
export function onUpdateStatus(cb: (s: UpdateStatus) => void) { listeners.add(cb); return () => { listeners.delete(cb); }; }

/** Pick the APK and release info from a GitHub "latest release" payload. */
export function parseRelease(rel: { tag_name?: string; body?: string; html_url?: string; assets?: { name: string; browser_download_url: string }[] }) {
  const apk = rel.assets?.find(a => /\.apk$/i.test(a.name));
  return { latest: (rel.tag_name ?? '').replace(/^v/i, ''), notes: (rel.body ?? '').slice(0, 2000), url: rel.html_url, apkUrl: apk?.browser_download_url };
}

async function checkGithub(manifestUrl?: string) {
  set({ state: 'checking' });
  try {
    const url = manifestUrl ?? `https://api.github.com/repos/${REPO}/releases/latest`;
    const r = await fetch(url, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
    if (r.status === 404) { set({ state: 'none' }); return; }   // no releases yet
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const info = parseRelease(await r.json());
    set({ ...info, state: info.latest && compareVersions(info.latest, APP_VERSION) > 0 ? 'available' : 'none' });
  } catch (e) { set({ state: 'error', error: (e as Error).message }); }
}

export function initUpdates() {
  const platform = detectPlatform();
  set({ platform, current: platform === 'desktop' ? window.inkbeatDesktop!.version : APP_VERSION, manual: platform !== 'desktop' || !!window.inkbeatDesktop?.manualUpdate });
  const params = new URLSearchParams(location.search);
  const testManifest = params.get('updateManifest') ?? undefined;   // E2E/test hook only
  if (platform === 'desktop') {
    const b = window.inkbeatDesktop!;
    b.onUpdate(e => {
      if (e.type === 'checking') set({ state: 'checking' });
      else if (e.type === 'available') {
        set({ state: 'available', latest: e.version, notes: e.notes });
        // At launch nothing is being worked on yet: install right away (can be postponed or turned off).
        if (!status.manual && autoAtLaunchAllowed() && performance.now() < LAUNCH_WINDOW_MS && !busyReason()) {
          set({ auto: true, state: 'downloading', progress: 0 });
          b.download().catch(err => set({ auto: false, state: 'available', error: String(err) }));
        }
      }
      else if (e.type === 'none') set({ state: 'none' });
      else if (e.type === 'progress') set({ state: 'downloading', progress: e.percent });
      else if (e.type === 'downloaded') {
        set({ state: 'ready', progress: 100 });
        if (status.auto && !busyReason()) setTimeout(() => { if (status.auto) { runtime.stop(); b.install(true); } }, 800);
      }
      else if (e.type === 'error') {
        // A failed download after the user clicked: keep the banner and offer the download page instead.
        if (e.fallbackUrl) set({ state: 'available', manual: true, url: e.fallbackUrl, error: e.message });
        else if (status.state !== 'available') set({ state: 'error', error: e.message });
      }
    });
    b.check().catch(() => {});
    setInterval(() => { if (status.state === 'none' || status.state === 'error') b.check().catch(() => {}); }, 30 * 60 * 1000);
  } else if (platform === 'android' || testManifest || location.hostname === '127.0.0.1' || location.hostname === 'localhost') {
    checkGithub(testManifest);
    setInterval(() => { if (status.state !== 'available') checkGithub(testManifest); }, 30 * 60 * 1000);
  }
}

export function dismissUpdate() { set({ dismissed: true }); }

/** "Check for updates" button: asks right now (desktop: the app's updater; Android/web: the GitHub release). */
export async function checkForUpdates(): Promise<UpdateStatus> {
  set({ state: 'checking', error: undefined, dismissed: false });
  try {
    if (status.platform === 'desktop') {
      await window.inkbeatDesktop!.check();
      // The updater answers through onUpdate; wait for it (max 30 s).
      const t0 = Date.now();
      while (status.state === 'checking' && Date.now() - t0 < 30000) await new Promise(r => setTimeout(r, 250));
      if (status.state === 'checking') set({ state: 'error', error: 'no answer from the update server' });
    } else {
      await checkGithub(new URLSearchParams(location.search).get('updateManifest') ?? undefined);
      if (status.state === 'checking') set({ state: 'none' });
    }
  } catch (e) { set({ state: 'error', error: (e as Error).message }); }
  return status;
}
/** Stop the automatic launch-time update (it stays available in the banner). */
export function postponeAutoUpdate() { set({ auto: false, dismissed: false }); }

/** First 90 s after start count as "at launch". */
const LAUNCH_WINDOW_MS = 90_000;
export function autoAtLaunchAllowed(): boolean { try { return localStorage.getItem('inkbeat.autoUpdate') !== '0'; } catch { return true; } }
export function setAutoAtLaunch(on: boolean) { try { localStorage.setItem('inkbeat.autoUpdate', on ? '1' : '0'); } catch { /* private mode */ } }

/** User clicked "Update". Returns a message if refused (busy). */
export async function startUpdate(save: () => Promise<void>): Promise<string | null> {
  const busy = busyReason();
  if (busy) return busy;
  if (status.platform === 'desktop' && status.manual) {
    if (status.url) window.open(status.url, '_blank'); else await window.inkbeatDesktop!.download();
    return null;
  }
  if (status.platform === 'desktop') {
    await save();
    runtime.stop();
    if (status.state === 'ready') { await window.inkbeatDesktop!.install(); return null; }
    set({ state: 'downloading', progress: 0 });
    await window.inkbeatDesktop!.download();
    return null;
  }
  const target = status.platform === 'android' ? status.apkUrl ?? status.url : status.url;
  if (target) window.open(target, '_blank');
  return null;
}
