import manifest from '../core/model-files.json';
import { toast } from './store';
import { t } from '../ui/i18n';

export interface ModuleDef { id: string; kind: 'transformers' | 'file' | 'ggml'; repo: string; bundle: boolean; desktopOnly?: boolean; for?: string; approxMb: number; license: string; source: string; files: string[] }
const ALL: ModuleDef[] = (manifest as { modules: ModuleDef[] }).modules;
const isDesktop = () => !!(window as unknown as { inkbeatDesktop?: unknown }).inkbeatDesktop;
/** Modules of this platform: the native (whisper.cpp) models exist only in the desktop app. */
export const MODULES: ModuleDef[] = new Proxy([] as ModuleDef[], { get: (_t, k) => { const list = ALL.filter(m => !m.desktopOnly || isDesktop()); const v = (list as any)[k]; return typeof v === 'function' ? v.bind(list) : v; } });

export const MODULE_TITLES: Record<string, string> = {
  'whisper-tiny-native': 'Speech recognition — fast (fast engine)',
  'whisper-base-native': 'Speech recognition — better (fast engine)',
  'whisper-small-native': 'Speech recognition — best (fast engine)',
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

type NativeInfo = { available: boolean; models: string[] };
async function nativeInfo(): Promise<NativeInfo | null> {
  const api = (window as unknown as { inkbeatDesktop?: { nativeAsr?: { info: () => Promise<NativeInfo> } } }).inkbeatDesktop?.nativeAsr;
  try { return api ? await api.info() : null; } catch { return null; }
}

export async function checkModules(): Promise<Record<string, ModuleState>> {
  set({ state: 'checking' });
  const mods: Record<string, ModuleState> = {};
  const native = await nativeInfo();
  for (const m of MODULES) {
    if (m.kind === 'ggml') { mods[m.id] = native?.available && native.models.includes(m.for ?? '') ? 'ready' : 'missing'; continue; }
    // Desktop with the native engine: the built-in Whisper copy is only a fallback, not installed in advance.
    if (m.id.startsWith('whisper-') && native?.available && native.models.includes(m.id)) { mods[m.id] = 'ready'; continue; }
    mods[m.id] = (await Promise.all(m.files.map(f => fileStored(m, f)))).every(Boolean) ? 'ready' : 'missing';
  }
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
  if (h) return;
  const bytes = new Uint8Array(got); let o = 0; for (const p of parts) { bytes.set(p, o); o += p.length; }
  const c = await caches.open(cacheName(m));
  await c.put(HF + rel(m, f), new Response(bytes, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(got) } }));
}

let running: Promise<void> | null = null;
export function installAllModules(): Promise<void> {
  if (running) return running;
  running = (async () => {
    const mods = await checkModules();
    const todo = MODULES.filter(m => mods[m.id] !== 'ready' && m.kind !== 'ggml');   // native models come only with the installer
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
export function setAutoInstall(on: boolean) { try { localStorage.setItem('inkbeat.autoModules', on ? '1' : '0'); } catch { } }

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

export const allModuleIds = () => MODULES.map(m => m.id);
