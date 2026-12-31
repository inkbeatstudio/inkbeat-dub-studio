import { t as tr } from '../ui/i18n';
import { OverallProgress } from '../core/progress';
import { planParallel, splitBalanced, ParallelPlan } from '../core/parallel';
import { packItems, buildWindow, assignChunks, trimToSpeech } from '../core/asrpack';
import { store, runtime, edit, toast, getKv, setKv } from './store';
import { byId, Project } from '../core/model';
import { mixToMono } from '../core/vad';
import { resampleTo } from '../core/resample';
import { applyTexts, clusterEmbeddings, cleanTranscript } from '../core/mlcore';
import * as E from '../core/edit';
import type { Tier } from './device';

export type MlTask = 'asr' | 'translate' | 'speaker';
export interface ModelEntry { id: string; task: MlTask; hf: string; approxMb: number; tiers: Tier[]; license: string; note: string; dtype: string | Record<string, string> }

export const MODEL_REGISTRY: ModelEntry[] = [
  { id: 'whisper-tiny', task: 'asr', hf: 'onnx-community/whisper-tiny', approxMb: 70, tiers: ['lite', 'standard', 'pro'], license: 'Apache-2.0 (openai/whisper-tiny)', note: 'Fastest, lowest accuracy; multilingual. Checked in a real browser (CI): loads, transcribes', dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' } },
  { id: 'whisper-base', task: 'asr', hf: 'onnx-community/whisper-base', approxMb: 80, tiers: ['standard', 'pro'], license: 'Apache-2.0 (openai/whisper-base)', note: 'Balanced', dtype: 'q8' },
  { id: 'whisper-small', task: 'asr', hf: 'onnx-community/whisper-small', approxMb: 250, tiers: ['pro'], license: 'Apache-2.0 (openai/whisper-small)', note: 'Best quality here; slow on weak devices', dtype: 'q8' },
  { id: 'opus-mt-en-uk', task: 'translate', hf: 'Xenova/opus-mt-en-uk', approxMb: 110, tiers: ['standard', 'pro'], license: 'Apache-2.0 (Helsinki-NLP/opus-mt-en-uk)', note: 'English → Ukrainian. Checked in a real browser (CI): loads, translates', dtype: 'q8' },
  { id: 'wavlm-sv', task: 'speaker', hf: 'Xenova/wavlm-base-plus-sv', approxMb: 100, tiers: ['pro'], license: 'not declared by microsoft/wavlm-base-plus-sv (downloaded from the hub, not redistributed)', note: 'Speaker embeddings (x-vector) for voice grouping', dtype: 'q8' },
];

export function defaultAsr(_tier: 'lite' | 'standard' | 'pro'): string { return 'whisper-base'; }
export const packFor = (_id: string) => true;

let worker: Worker | null = null;
const listeners = new Set<(m: any) => void>();
function makeWorker(threads?: number): Worker {
  const w = new Worker('ml-worker.js', { type: 'module' });
  w.onmessage = ev => { for (const l of listeners) l(ev.data); };
  const host = (window as unknown as { inkbeatDesktop?: { modelHost?: string } }).inkbeatDesktop?.modelHost;
  w.postMessage({ type: 'config', remoteHost: host, threads });
  return w;
}
function getWorker(): Worker {
  if (!worker) {
    worker = makeWorker(currentPlan?.threads);
    worker.onerror = () => { for (const l of [...listeners]) l({ type: 'error', message: 'ML worker not available (dist/ml-worker.js missing) — run BUILD_WEB.bat (needs Node.js) to build it' }); worker = null; };
  }
  return worker;
}

/** Extra recognition workers (the main worker is the first); stopped after a while without work to free memory. */
let extra: Worker[] = [];
let currentPlan: ParallelPlan | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
function poolOf(n: number): Worker[] {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  while (extra.length < n - 1) extra.push(makeWorker(currentPlan?.threads));
  return [getWorker(), ...extra.slice(0, n - 1)];
}
export function releasePoolNow() { if (idleTimer) clearTimeout(idleTimer); idleTimer = null; for (const w of extra) w.terminate(); extra = []; }
function releasePoolLater() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { for (const w of extra) w.terminate(); extra = []; }, 120000);
}
export async function recognitionPlan(entry: ModelEntry): Promise<ParallelPlan> {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const isolated = !!(globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated;
  const { device } = await runtimeFor(entry);
  if (device === 'webgpu') return { workers: 1, threads: 1 };     // one GPU: one model
  return planParallel({ cores: nav.hardwareConcurrency || 2, isolated, memoryGb: nav.deviceMemory, modelMb: entry.approxMb });
}

export async function consentedModels(): Promise<string[]> { return MODEL_REGISTRY.map(m => m.id); }
export async function setConsent(id: string, on: boolean) {
  const c = new Set(await consentedModels()); on ? c.add(id) : c.delete(id); await setKv('ml.consent', [...c]);
}
/** Where models run. Default: the processor (multithreaded in the desktop app) with the int8 models shipped with the
 * app — measured in CI. The video card only on request ("Video card" in Settings): WebGPU gets the formats it
 * supports well (fp32 encoder, 4-bit decoder; downloaded on first use) instead of int8, which is slow there. */
export const preferredDevice = async (): Promise<'webgpu' | 'wasm'> => {
  const pref = (await import('./appprefs')).getAppPrefs().mlDevice;
  if (pref !== 'gpu') return 'wasm';
  try { const g = (navigator as any).gpu; return g && (await g.requestAdapter()) ? 'webgpu' : 'wasm'; } catch { return 'wasm'; }
};
export async function runtimeFor(entry: ModelEntry): Promise<{ device: 'webgpu' | 'wasm'; dtype: any }> {
  const device = entry.task === 'asr' ? await preferredDevice() : 'wasm';
  return { device, dtype: device === 'webgpu' ? { encoder_model: 'fp32', decoder_model_merged: 'q4' } : entry.dtype };
}

/** Quick fingerprint of a line's audio (for the recognition cache). */
export function audioKey(x: Float32Array): string {
  let h = 2166136261 >>> 0;
  const step = Math.max(1, Math.floor(x.length / 4000));
  for (let i = 0; i < x.length; i += step) { h ^= Math.round(x[i] * 32767) & 0xffff; h = Math.imul(h, 16777619) >>> 0; }
  return `${x.length.toString(36)}-${h.toString(36)}`;
}

export function friendlyMlError(msg: string): string {
  if (/failed to fetch|networkerror|load failed|err_internet|err_name_not_resolved|http (403|5\d\d)/i.test(msg))
    return tr('The module could not be downloaded (no internet?). Connect to the internet once — it installs by itself and then works offline.') + ` (${msg})`;
  return msg;
}

let requestSeq = 0;
function call(msg: any, transfer: Transferable[] = [], onProgress?: (stage: string, f: number) => void, onPartial?: (items: any[]) => void, target?: Worker): Promise<any> {
  const w = target ?? getWorker();
  const agg = new OverallProgress(msg.type === 'load' ? 1 : 0.12);
  let workStage = 'Working';
  const emit = () => onProgress?.(agg.stage === 'loading' ? 'Loading the model' : workStage, agg.value());
  const tick = onProgress ? setInterval(emit, 200) : null;
  const rid = ++requestSeq;
  return new Promise((resolve, reject) => {
    const done = () => { listeners.delete(l); if (tick) clearInterval(tick); };
    const l = (m: any) => {
      if (m.rid !== undefined && m.rid !== rid) return;
      if (m.type === 'progress') { workStage = m.stage; agg.work(m.f); emit(); }
      else if (m.type === 'partial') onPartial?.(m.items);
      else if (m.type === 'download') { agg.download(String(m.file ?? ''), m.loaded ?? 0, m.total ?? 0); emit(); }
      else if (m.type === 'model-ready') { agg.ready(); emit(); }
      else if (m.type === 'result' || m.type === 'loaded') { if (m.type === 'loaded') agg.download('_', 1, 1); else agg.work(1); emit(); done(); resolve(m); }
      else if (m.type === 'error') { done(); reject(new Error(friendlyMlError(String(m.message)))); }
    };
    listeners.add(l);
    w.postMessage({ ...msg, rid }, transfer);
  });
}
export function cancelMl() { for (const w of [worker, ...extra]) w?.postMessage({ type: 'cancel' }); }

async function ensure(_entry: ModelEntry) { }

export async function downloadModel(entry: ModelEntry, onProgress?: (stage: string, f: number) => void) {
  await setConsent(entry.id, true);
  try { const rt = await runtimeFor(entry); await call({ type: 'load', task: entry.task, model: entry.hf, device: rt.device, dtype: rt.dtype }, [], onProgress); }
  catch (e) { await setConsent(entry.id, false); throw e; }
}
export async function deleteModel(entry: ModelEntry) {
  await setConsent(entry.id, false);
  try { for (const name of await caches.keys()) { const c = await caches.open(name); for (const req of await c.keys()) if (req.url.includes(entry.hf)) await c.delete(req); } } catch { }
}

async function longFilmAudio(p: Project): Promise<{ x16: Float32Array; offset: number } | null> {
  if (!p.video || p.video.audioMode !== 'element') return null;
  const ap = await import('./autoprep');
  if (ap.longAudio16k?.projectId === p.id && ap.longAudio16k.mediaId === p.video.mediaId) return ap.longAudio16k;
  const { getMediaBlob } = await import('./store');
  const { startAudioDecode } = await import('./analysisClient');
  const blob = await getMediaBlob(p.video.mediaId); if (!blob) return null;
  const x16 = await startAudioDecode(blob).promise; if (!x16) return null;
  return { x16, offset: p.video.offset };
}

function cueAudio(p: Project, cueId: string, long?: { x16: Float32Array; offset: number } | null): Float32Array | null {
  const cue = byId(p.cues, cueId); if (!cue) return null;
  const oc = p.clips.find(c => byId(p.tracks, c.trackId)?.kind === 'original' && c.start < cue.end && c.start + c.length > cue.start);
  const pcm = oc && runtime.pcm.get(oc.mediaId);
  if ((!oc || !pcm) && long) {
    const k = 16000 / p.sampleRate, a = Math.max(0, Math.round((cue.start - long.offset) * k)), b = Math.round((cue.end - long.offset) * k);
    return b > a ? long.x16.slice(a, Math.min(long.x16.length, b)) : null;
  }
  if (!oc || !pcm) return null;
  const a = Math.max(cue.start, oc.start), b = Math.min(cue.end, oc.start + oc.length);
  return resampleTo(mixToMono(pcm).slice(oc.srcOffset + a - oc.start, oc.srcOffset + b - oc.start), p.sampleRate, 16000);
}

export async function mlSelftest(asrIds: string[] = ['whisper-tiny']): Promise<{ asr: Record<string, string>; translation: string; isolated: boolean; ms: Record<string, number> }> {
  const ms: Record<string, number> = {};
  const mt = MODEL_REGISTRY.find(m => m.id === 'opus-mt-en-uk')!;
  const asr: Record<string, string> = {};
  for (const id of asrIds) {
    const e = MODEL_REGISTRY.find(m => m.id === id); if (!e) continue;
    const pcm = new Float32Array(32000).map((_, i) => 0.3 * Math.sin(2 * Math.PI * 220 * i / 16000) * Math.sin(Math.PI * i / 32000));
    const t0 = performance.now();
    const a = await call({ type: 'asr', model: e.hf, device: 'wasm', dtype: e.dtype, language: 'en', items: [{ id: 'x', pcm }] }, [pcm.buffer]);
    ms[id] = Math.round(performance.now() - t0);
    asr[id] = String(a.items[0]?.text ?? '') + ` [threads ${a.stats?.threads ?? '?'}]`;
  }
  const t = await call({ type: 'translate', model: mt.hf, device: 'wasm', dtype: mt.dtype, items: [{ id: 'y', text: 'Good morning, my friend.' }] });
  return { asr, translation: String(t.items[0]?.text ?? ''), isolated: !!(globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated, ms };
}

export let lastAsrStats: { windows: number; retried: number; lines: number; ms: number; threads: number; workers?: number; engine?: string } | null = null;

export async function transcribeCues(entry: ModelEntry, language: string, onProgress?: (s: string, f: number) => void, opts: { pack?: boolean; cache?: boolean; budget?: boolean; workers?: number; engine?: 'native' | 'wasm'; trim?: boolean } = {}): Promise<number> {
  await ensure(entry);
  const p = store.state.project!; const items: { id: string; pcm: Float32Array }[] = [];
  const long = p.clips.some(c => byId(p.tracks, c.trackId)?.kind === 'original') ? null : await longFilmAudio(p);
  const order = [...p.cues].sort((a, b) => a.start - b.start);
  const cache = (opts.cache === false ? {} : (await getKv<Record<string, string>>('asr.cache')) ?? {}) as Record<string, string>;
  const cached: { cueId: string; text: string }[] = [];
  const keys = new Map<string, string>();
  for (const c of order) if (!c.original.trim()) {
    const raw = cueAudio(p, c.id, long); if (!raw || raw.length <= 1600) continue;
    // Only the speech is recognised: silence around it is cut, lines without speech are skipped.
    const a = opts.trim === false ? raw : trimToSpeech(raw, 16000); if (!a) continue;
    const k = `${entry.id}:${language}:${audioKey(a)}`; keys.set(c.id, k);
    if (cache[k] !== undefined) cached.push({ cueId: c.id, text: cache[k] }); else items.push({ id: c.id, pcm: a });
  }
  if (!items.length && !cached.length) { toast('No cues without original text (with Original audio) to transcribe', 'info'); return 0; }
  const label = `ASR (${entry.id}) — review`;
  let n = 0;
  // Lines recognised before (same audio, same model) come from the cache at once.
  if (cached.length) edit('ASR: transcribe cues', d => { n += applyTexts(d, cached.map(x => ({ cueId: x.cueId, text: cleanTranscript(x.text) })), 'original', label); }, 'asr-run');
  if (items.length) {
    // Text appears on the lines as each part is recognised (one undo step for the whole run).
    const onPartial = (got: { id: string; text: string }[]) => {
      if (!store.state.project) return;
      edit('ASR: transcribe cues', d => { n += applyTexts(d, got.map(x => ({ cueId: x.id, text: cleanTranscript(x.text) })).filter(x => !byId(d.cues, x.cueId)?.original.trim()), 'original', label); }, 'asr-run');
      for (const x of got) { const k = keys.get(x.id); if (k) cache[k] = x.text; }
    };
    const res = await recognizeItems(entry, items, language, { pack: opts.pack, budget: opts.budget, workers: opts.workers, engine: opts.engine }, onProgress, onPartial);
    onPartial(res.items);
    const ks = Object.keys(cache); if (ks.length > 5000) for (const k of ks.slice(0, ks.length - 5000)) delete cache[k];
    await setKv('asr.cache', cache).catch(() => {});
  }
  return n;
}

/** Recognise raw 16 kHz clips (in order) with the chosen engine; partial results as they come. */
type NativeAsrApi = { info: () => Promise<{ available: boolean; models: string[]; threads: number }>; transcribe: (m: string, pcm: Float32Array, lang: string) => Promise<{ text: string; segments: { start: number; end: number; text: string }[] }> };
const nativeApi = (): NativeAsrApi | undefined => (window as unknown as { inkbeatDesktop?: { nativeAsr?: NativeAsrApi } }).inkbeatDesktop?.nativeAsr;
/** Whether the desktop app's native engine (whisper.cpp) can recognise with this model. */
export async function nativeAvailable(modelId: string): Promise<boolean> {
  const api = nativeApi(); if (!api) return false;
  if ((await import('./appprefs')).getAppPrefs().asrEngine === 'wasm') return false;
  try { const i = await api.info(); return i.available && i.models.includes(modelId); } catch { return false; }
}

/** Native path: the same packing and text assignment, one window after another through whisper.cpp. */
async function recognizeNative(api: NativeAsrApi, entry: ModelEntry, items: { id: string; pcm: Float32Array }[], language: string, pack: boolean,
  onProgress?: (s: string, f: number) => void, onPartial?: (got: { id: string; text: string }[]) => void) {
  const pcm = new Map(items.map(i => [i.id, i.pcm]));
  const out = new Map<string, string>();
  const agg = new OverallProgress(0.03); agg.ready();
  const tick = onProgress ? setInterval(() => onProgress('ASR', agg.value()), 200) : null;
  const totalSec = items.reduce((n, i) => n + i.pcm.length, 0) / 16000 || 1; let done = 0;
  const t0 = performance.now(); let windows = 0, retried = 0;
  const alone = async (id: string) => { const r = await api.transcribe(entry.id, pcm.get(id)!, language); out.set(id, r.text); onPartial?.([{ id, text: r.text }]); };
  try {
    const wins = pack ? packItems(items.map(i => ({ id: i.id, samples: i.pcm.length })), 16000) : items.map(i => ({ items: [{ id: i.id, start: 0, end: i.pcm.length / 16000 }], samples: i.pcm.length }));
    for (const w of wins) {
      windows++;
      const sec = w.items.reduce((n, it) => n + (it.end - it.start), 0);
      if (w.items.length === 1) await alone(w.items[0].id);
      else {
        const r = await api.transcribe(entry.id, buildWindow(w, pcm, 16000), language);
        const { texts, ambiguous } = assignChunks(w, r.segments, w.samples / 16000);
        const got = [...texts].filter(([id]) => !ambiguous.has(id)).map(([id, text]) => ({ id, text }));
        for (const g of got) out.set(g.id, g.text);
        onPartial?.(got);
        for (const it of w.items) if (ambiguous.has(it.id) || (!out.has(it.id) && it.end - it.start > 1.2)) { retried++; await alone(it.id); }
      }
      done += sec; agg.work(done / totalSec);
    }
  } finally { if (tick) clearInterval(tick); }
  onProgress?.('ASR', 1);
  lastAsrStats = { windows, retried, lines: items.length, ms: Math.round(performance.now() - t0), threads: (await api.info()).threads, workers: 1, engine: 'native' } as typeof lastAsrStats;
  return { items: items.filter(i => out.has(i.id)).map(i => ({ id: i.id, text: out.get(i.id)! })) };
}

export async function recognizeItems(entry: ModelEntry, items: { id: string; pcm: Float32Array }[], language: string,
  opts: { pack?: boolean; budget?: boolean; workers?: number; engine?: 'native' | 'wasm' } = {}, onProgress?: (s: string, f: number) => void,
  onPartial?: (got: { id: string; text: string }[]) => void): Promise<{ items: { id: string; text: string }[] }> {
  const api = nativeApi();
  if (api && opts.engine !== 'wasm' && (opts.engine === 'native' || await nativeAvailable(entry.id))) {
    try { return await recognizeNative(api, entry, items.map(i => ({ id: i.id, pcm: i.pcm.slice() })), language, opts.pack ?? true, onProgress, onPartial); }
    catch (e) { if (opts.engine === 'native') throw e; toast(tr('The fast recognition engine could not start; using the built-in one.') + ` (${(e as Error).message.slice(0, 120)})`, 'warn', 9000); }
  }
  const rt = await runtimeFor(entry);
  const plan = opts.workers ? { workers: opts.workers, threads: 1 } : await recognitionPlan(entry);
  currentPlan = plan;
  const groups = splitBalanced(items, Math.min(plan.workers, Math.max(1, Math.floor(items.length / 4))), i => i.pcm.length);
  const pool = poolOf(groups.length);
  const sizes = groups.map(g => g.reduce((n, i) => n + i.pcm.length, 0)), total = sizes.reduce((a, b) => a + b, 0) || 1;
  const fs = groups.map(() => 0); let stage = 'ASR';
  const results = await Promise.all(groups.map((g, k) => call(
    { type: 'asr', model: entry.hf, device: rt.device, dtype: rt.dtype, language, items: g, pack: opts.pack ?? packFor(entry.id), budget: opts.budget },
    g.map(i => i.pcm.buffer),
    (st, f) => { fs[k] = f; stage = st; onProgress?.(stage, fs.reduce((n, x, j) => n + x * sizes[j], 0) / total); },
    onPartial, pool[k])));
  releasePoolLater();
  const st = results.map(r => r.stats).filter(Boolean);
  lastAsrStats = st.length ? { windows: st.reduce((n, x) => n + x.windows, 0), retried: st.reduce((n, x) => n + x.retried, 0), lines: st.reduce((n, x) => n + x.lines, 0), ms: Math.max(...st.map(x => x.ms)), threads: st[0].threads, workers: groups.length } : null;
  return { items: results.flatMap(r => r.items) };
}

/** Speed test on the user's own lines: every available way of recognising, the same lines; the fastest is
 * switched on. Returns the measurements. */
export async function speedTest(onProgress?: (label: string, f: number) => void): Promise<{ id: string; label: string; s: number | null; error?: string }[]> {
  const p = store.state.project; if (!p) throw new Error('Open a project with a video first');
  const long = p.clips.some(c => byId(p.tracks, c.trackId)?.kind === 'original') ? null : await longFilmAudio(p);
  const items: { id: string; pcm: Float32Array }[] = [];
  for (const c of [...p.cues].sort((a, b) => a.start - b.start)) { const a = cueAudio(p, c.id, long); if (a && a.length > 8000) items.push({ id: c.id, pcm: a }); if (items.length >= 8) break; }
  if (items.length < 2) throw new Error('The video needs at least two lines with speech');
  const entry = MODEL_REGISTRY.find(m => m.id === 'whisper-base')!;
  const ap = await import('./appprefs');
  const before = ap.getAppPrefs();
  const ways: { id: string; label: string; set: () => void; run: boolean }[] = [
    { id: 'native', label: 'Fast engine (processor)', set: () => ap.setAppPrefs({ asrEngine: 'auto', mlDevice: 'auto' }), run: await nativeAvailable(entry.id) || (!!nativeApi() && (await nativeApi()!.info().catch(() => ({ models: [] as string[] }))).models.includes(entry.id)) },
    { id: 'wasm', label: 'Built-in engine (processor)', set: () => ap.setAppPrefs({ asrEngine: 'wasm', mlDevice: 'auto' }), run: true },
    { id: 'gpu', label: 'Built-in engine (video card)', set: () => ap.setAppPrefs({ asrEngine: 'wasm', mlDevice: 'gpu' }), run: !!(navigator as any).gpu && !!(await (navigator as any).gpu.requestAdapter().catch(() => null)) },
  ];
  const res: { id: string; label: string; s: number | null; error?: string }[] = [];
  let k = 0;
  for (const w of ways.filter(x => x.run)) {
    onProgress?.(w.label, k / ways.length); k++;
    w.set();
    try {
      // Load first, measure the recognition alone.
      if (w.id !== 'native') await downloadModel(entry);
      const t0 = performance.now();
      await recognizeItems(entry, items.map(i => ({ id: i.id, pcm: i.pcm.slice() })), '', { engine: w.id === 'native' ? 'native' : 'wasm' });
      res.push({ id: w.id, label: w.label, s: +((performance.now() - t0) / 1000).toFixed(1) });
    } catch (e) { res.push({ id: w.id, label: w.label, s: null, error: (e as Error).message.slice(0, 160) }); }
  }
  const best = res.filter(r => r.s !== null).sort((a, b) => a.s! - b.s!)[0];
  if (best) ways.find(w => w.id === best.id)!.set(); else ap.setAppPrefs({ asrEngine: before.asrEngine, mlDevice: before.mlDevice });
  onProgress?.('', 1);
  return res;
}

/** CI self-test of the desktop app's native engine on the demo episode: speech recognition of its four lines,
 * word recall against the subtitles. */
export async function nativeSelftest(modelId = 'whisper-base'): Promise<{ recall: number; ms: number; texts: string[]; stats: unknown }> {
  const [vid, srt] = await Promise.all([fetch('fixtures/demo_episode.mp4').then(r => r.arrayBuffer()), fetch('fixtures/demo_episode.srt').then(r => r.text())]);
  const ctx = new OfflineAudioContext(1, 16000 * 20, 16000);
  const buf = await ctx.decodeAudioData(vid);
  const mono = buf.getChannelData(0);
  const cues = [...srt.matchAll(/(\d\d):(\d\d):(\d\d),(\d\d\d) --> (\d\d):(\d\d):(\d\d),(\d\d\d)\s*\n(?:[^:\n]+: )?([^\n]+)/g)].map(m => {
    const t = (h: string, mi: string, se: string, ms: string) => +h * 3600 + +mi * 60 + +se + +ms / 1000;
    return { a: t(m[1], m[2], m[3], m[4]), b: t(m[5], m[6], m[7], m[8]), text: m[9] };
  });
  const items = cues.map((c, i) => ({ id: 'c' + i, pcm: mono.slice(Math.round((c.a - 0.2) * 16000), Math.round((c.b + 0.3) * 16000)) }));
  const entry = MODEL_REGISTRY.find(m => m.id === modelId)!;
  const t0 = performance.now();
  const r = await recognizeItems(entry, items, 'en', { engine: 'native' });
  const ms = Math.round(performance.now() - t0);
  const words = (x: string) => x.toLowerCase().match(/[a-z']+/g) ?? [];
  const texts = cues.map((_, i) => r.items.find(x => x.id === 'c' + i)?.text ?? '');
  const rec = cues.map((c, i) => { const h = new Set(words(texts[i])); const w = words(c.text); return w.filter(x => h.has(x)).length / Math.max(1, w.length); });
  return { recall: rec.reduce((a, b) => a + b, 0) / rec.length, ms, texts, stats: lastAsrStats };
}

export async function translateCues(entry: ModelEntry, onProgress?: (s: string, f: number) => void): Promise<number> {
  await ensure(entry);
  const p = store.state.project!;
  const items = p.cues.filter(c => c.original.trim() && !c.translation.trim()).map(c => ({ id: c.id, text: c.original }));
  if (!items.length) { toast('Nothing to translate (all cues translated or no original text)', 'info'); return 0; }
  const r = await call({ type: 'translate', model: entry.hf, device: 'wasm', dtype: entry.dtype, items }, [], onProgress);
  let n = 0;
  edit('MT: translate cues', d => { n = applyTexts(d, r.items.map((x: any) => ({ cueId: x.id, text: x.text })), 'translation', `MT (${entry.id}) — adapt & approve`); });
  return n;
}

export async function translateSome(entry: ModelEntry, ids: string[]): Promise<number> {
  await ensure(entry);
  const p = store.state.project!; const want = new Set(ids);
  const items = p.cues.filter(c => want.has(c.id) && c.original.trim() && !c.translation.trim()).map(c => ({ id: c.id, text: c.original }));
  if (!items.length) return 0;
  const r = await call({ type: 'translate', model: entry.hf, device: 'wasm', dtype: entry.dtype, items }, []);
  let n = 0;
  edit('MT: translate cues', d => { n = applyTexts(d, r.items.map((x: any) => ({ cueId: x.id, text: x.text })), 'translation', `MT (${entry.id}) — adapt & approve`); }, 'asr-run');
  return n;
}

export async function speakerEmbeddings(items: { id: string; pcm: Float32Array }[], entry: ModelEntry): Promise<{ id: string; vec: number[] }[]> {
  const r = await call({ type: 'speaker', model: entry.hf, device: 'wasm', dtype: entry.dtype, items }, items.map(i => i.pcm.buffer));
  return r.items;
}

export async function regroupVoices(entry: ModelEntry, k = 0, onProgress?: (s: string, f: number) => void): Promise<{ k: number; silhouette: number }> {
  await ensure(entry);
  const p = store.state.project!;
  const items: { id: string; pcm: Float32Array }[] = [];
  const long = p.clips.some(c => byId(p.tracks, c.trackId)?.kind === 'original') ? null : await longFilmAudio(p);
  for (const c of p.cues) { const a = cueAudio(p, c.id, long); if (a && a.length > 8000) items.push({ id: c.id, pcm: a.slice(0, 16000 * 6) }); }
  if (items.length < 2) throw new Error('Need at least two cues with Original audio');
  const r = await call({ type: 'speaker', model: entry.hf, device: 'wasm', dtype: entry.dtype, items }, items.map(i => i.pcm.buffer), onProgress);
  const cl = clusterEmbeddings(r.items.map((x: any) => x.vec), k);
  edit('ML: regroup voices', d => {
    const ids: string[] = [];
    for (let s = 0; s < cl.k; s++) { const name = `Voice ${s + 1}`; ids.push((d.characters.find(c => c.name === name) ?? E.addCharacter(d, name, { notes: 'Speaker-embedding cluster — rename or merge' })).id); }
    r.items.forEach((x: any, i: number) => {
      const cue = byId(d.cues, x.id); if (!cue) return;
      const cur = byId(d.characters, cue.characterId);
      if (!cur || /^(Speaker|Voice) \d+$/.test(cur.name)) { cue.characterId = ids[cl.labels[i]]; E.ensureCharacterTrack(d, cue.characterId); }
    });
  });
  return { k: cl.k, silhouette: cl.silhouette };
}
