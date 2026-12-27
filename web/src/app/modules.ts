/** App modules (speech recognition, translation, voice grouping, voice removal): all are part of the app.
 * Desktop installers ship the ones whose licenses allow it; everything else is installed automatically at the
 * first start (no per-module choice), then works offline. */
import manifest from '../core/model-files.json';
import { toast } from './store';
import { t } from '../ui/i18n';

export interface ModuleDef { id: string; kind: 'transformers' | 'file'; repo: string; bundle: boolean; approxMb: number; license: string; source: string; files: string[] }
export const MODULES: ModuleDef[] = (manifest as { modules: ModuleDef[] }).modules;

export const MODULE_TITLES: Record<string, string> = {
  'whisper-tiny': 'Speech recognition — fast',
  'whisper-base': 'Speech recognition — better',
  'whisper-small': 'Speech recognition — best',
  'opus-mt-en-uk': 'Translation English → Ukrainian',
  'wavlm-sv': 'Telling characters apart by voice',
  'spleeter-2stems': 'Removing the original voices',
};

const HF = 'https://huggingface.co/';
const host = () => (window as unknown as { inkbeatDesktop?: { modelHost?: string } }).inkbeatDesktop?.modelHost;
const cacheName = (m: ModuleDef) => (m.kind === 'transformers' ? 'transformers-cache' : 'inkbeat-models');
const rel = (m: ModuleDef, f: string) => `${m.repo}/resolve/main/${f}`;

export type ModuleState = 'ready' | 'missing' | 'installing' | 'error';
export interface ModulesStatus { state: 'idle' | 'checking' | 'installing' | 'done' | 'error'; modules: Record<string, ModuleState>; current?: string; progress?: number; error?: string; bundledOnDisk?: boolean }
let status: ModulesStatus = { state: 'idle', modules: {} };
const listeners = new Set<(s: ModulesStatus) => void>();
const set = (p: Partial<ModulesStatus>) => { status = { ...status, ...p }; for (const l of listeners) l(status); };
export const getModulesStatus = () => status;
export function onModulesStatus(cb: (s: ModulesStatus) => void) { listeners.add(cb); return () => { listeners.delete(cb); }; }

async function fileStored(m: ModuleDef, f: string): Promise<boolean> {
  const h = host();
  if (h) {
    try { const r = await fetch(h + rel(m, f), { headers: { 'x-inkbeat-local-only': '1', Range: 'bytes=0-0' } }); return r.status === 206 || r.status === 200; } catch { return false; }
  }
  try { const c = await caches.open(cacheName(m)); return !!(await c.match(HF + rel(m, f))); } catch { return false; }
}

export async function checkModules(): Promise<Record<string, ModuleState>> {
  set({ state: 'checking' });
  const mods: Record<string, ModuleState> = {};
  for (const m of MODULES) mods[m.id] = (await Promise.all(m.files.map(f => fileStored(m, f)))).every(Boolean) ? 'ready' : 'missing';
  set({ state: 'idle', modules: mods });
  return mods;
}

async function fetchFile(m: ModuleDef, f: string, onBytes: (n: number) => void) {
  const h = host();
  const url = h ? h + rel(m, f) : HF + rel(m, f);
  const r = await fetch(url);
  if (!r.ok || !r.body) throw new Error(`${m.id}/${f}: HTTP ${r.status}`);
  const reader = r.body.getReader(); const parts: Uint8Array[] = []; let got = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; got += value.length; onBytes(value.length); if (!h) parts.push(value); }
  if (h) return;            // the desktop app stored it on disk while streaming
  const bytes = new Uint8Array(got); let o = 0; for (const p of parts) { bytes.set(p, o); o += p.length; }
  const c = await caches.open(cacheName(m));
  await c.put(HF + rel(m, f), new Response(bytes, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(got) } }));
}

let running: Promise<void> | null = null;
/** Install every module that is not stored yet (sequentially, with progress). */
export function installAllModules(): Promise<void> {
  if (running) return running;
  running = (async () => {
    const mods = await checkModules();
    const todo = MODULES.filter(m => mods[m.id] !== 'ready');
    if (!todo.length) { set({ state: 'done', progress: 1 }); return; }
    const totalBytes = todo.reduce((n, m) => n + m.approxMb * 1048576, 0);
    let done = 0;
    set({ state: 'installing', progress: 0, error: undefined });
    for (const m of todo) {
      set({ current: m.id, modules: { ...status.modules, [m.id]: 'installing' } });
      try {
        for (const f of m.files) if (!(await fileStored(m, f))) await fetchFile(m, f, n => { done += n; set({ progress: Math.min(0.99, done / totalBytes) }); });
        set({ modules: { ...status.modules, [m.id]: 'ready' } });
      } catch (e) {
        set({ modules: { ...status.modules, [m.id]: 'error' }, error: (e as Error).message });
      }
    }
    const failed = MODULES.filter(m => status.modules[m.id] === 'error');
    set({ state: failed.length ? 'error' : 'done', current: undefined, progress: 1 });
    if (failed.length) toast(t('Some modules could not be installed (no internet?). They will be installed at the next start.'), 'warn', 9000);
    else toast(t('All modules are installed — everything works offline.'), 'ok', 6000);
  })().finally(() => { running = null; });
  return running;
}

export function autoInstallAllowed(): boolean { try { return localStorage.getItem('inkbeat.autoModules') !== '0'; } catch { return true; } }
export function setAutoInstall(on: boolean) { try { localStorage.setItem('inkbeat.autoModules', on ? '1' : '0'); } catch { /* private mode */ } }

/** At start: install whatever is missing in the background (not under test automation unless asked). */
export async function autoInstallAtStart() {
  const q = new URLSearchParams(location.search);
  if ((navigator as Navigator & { webdriver?: boolean }).webdriver && q.get('modules') !== 'auto') { await checkModules().catch(() => {}); return; }
  if (!autoInstallAllowed()) { await checkModules().catch(() => {}); return; }
  const mods = await checkModules().catch(() => ({} as Record<string, ModuleState>));
  if (Object.values(mods).some(s => s !== 'ready')) {
    toast(t('Installing the program modules in the background — you can work meanwhile.'), 'info', 6000);
    installAllModules().catch(() => {});
  }
}

/** Modules are part of the app: every model counts as enabled (no per-model consent). */
export const allModuleIds = () => MODULES.map(m => m.id);
