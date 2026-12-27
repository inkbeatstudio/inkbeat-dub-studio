// Optional ML: model registry, consent, worker client and project actions
// (transcribe cues, translate cues, re-detect voices with embeddings).
// Model sizes are approximate and must be confirmed on first download; model
// availability on the hub and licenses are listed as "to verify" until checked.
import { t as tr } from '../ui/i18n';
import { OverallProgress } from '../core/progress';
import { store, runtime, edit, toast, getKv, setKv } from './store';
import { byId, Project } from '../core/model';
import { mixToMono } from '../core/vad';
import { resampleTo } from '../core/resample';
import { applyTexts, clusterEmbeddings, cleanTranscript } from '../core/mlcore';
import * as E from '../core/edit';
import type { Tier } from './device';

export type MlTask = 'asr' | 'translate' | 'speaker';
export interface ModelEntry { id: string; task: MlTask; hf: string; approxMb: number; tiers: Tier[]; license: string; note: string; dtype: string }

export const MODEL_REGISTRY: ModelEntry[] = [
  { id: 'whisper-tiny', task: 'asr', hf: 'onnx-community/whisper-tiny', approxMb: 45, tiers: ['lite', 'standard', 'pro'], license: 'MIT (Whisper weights) — to verify', note: 'Fastest, lowest accuracy; multilingual. Checked in a real browser (CI): loads, transcribes', dtype: 'q8' },
  { id: 'whisper-base', task: 'asr', hf: 'onnx-community/whisper-base', approxMb: 80, tiers: ['standard', 'pro'], license: 'MIT (Whisper weights) — to verify', note: 'Balanced', dtype: 'q8' },
  { id: 'whisper-small', task: 'asr', hf: 'onnx-community/whisper-small', approxMb: 250, tiers: ['pro'], license: 'MIT (Whisper weights) — to verify', note: 'Best quality here; slow on weak devices', dtype: 'q8' },
  { id: 'opus-mt-en-uk', task: 'translate', hf: 'Xenova/opus-mt-en-uk', approxMb: 110, tiers: ['standard', 'pro'], license: 'CC-BY-4.0 (OPUS-MT) — to verify', note: 'English → Ukrainian. Checked in a real browser (CI): loads, translates', dtype: 'q8' },
  { id: 'wavlm-sv', task: 'speaker', hf: 'Xenova/wavlm-base-plus-sv', approxMb: 100, tiers: ['pro'], license: 'MIT (WavLM) — to verify', note: 'Speaker embeddings (x-vector) for voice grouping', dtype: 'q8' },
];

/** Default speech-recognition model for a device class: fast on weak devices, more accurate on strong ones. */
/** Measured on real speech (ML online CI, 4 lines): base with line packing 2.4 s and 80 % of words, tiny line by
 * line 3.4 s and 63 %, so base is the default even on weak devices; small (92 %) on powerful ones. */
export function defaultAsr(tier: 'lite' | 'standard' | 'pro'): string { return tier === 'pro' ? 'whisper-small' : 'whisper-base'; }
/** Line packing loses a little accuracy with the smallest model (CI: 63 % → 58 %), so tiny goes line by line. */
export const packFor = (id: string) => id !== 'whisper-tiny';

let worker: Worker | null = null;
const listeners = new Set<(m: any) => void>();
function getWorker(): Worker {
  if (!worker) {
    worker = new Worker('ml-worker.js', { type: 'module' });
    worker.onmessage = ev => { for (const l of listeners) l(ev.data); };
    // Desktop app: model files go through the app so they are stored in <install folder>/models.
    const host = (window as unknown as { inkbeatDesktop?: { modelHost?: string } }).inkbeatDesktop?.modelHost;
    if (host) worker.postMessage({ type: 'config', remoteHost: host });
    // A missing ml-worker.js (not committed to git; built by BUILD_WEB.bat) must fail loudly, not hang.
    worker.onerror = () => { for (const l of [...listeners]) l({ type: 'error', message: 'ML worker not available (dist/ml-worker.js missing) — run BUILD_WEB.bat (needs Node.js) to build it' }); worker = null; };
  }
  return worker;
}

/** All models are part of the app (installed with it or automatically at first start): no per-model consent. */
export async function consentedModels(): Promise<string[]> { return MODEL_REGISTRY.map(m => m.id); }
export async function setConsent(id: string, on: boolean) {
  const c = new Set(await consentedModels()); on ? c.add(id) : c.delete(id); await setKv('ml.consent', [...c]);
}
export const preferredDevice = async (): Promise<'webgpu' | 'wasm'> => {
  const pref = (await import('./appprefs')).getAppPrefs().mlDevice;
  if (pref === 'cpu') return 'wasm';
  try { const g = (navigator as any).gpu; return g && (await g.requestAdapter()) ? 'webgpu' : 'wasm'; } catch { return 'wasm'; }
};

/** Network failures while a module downloads on first use → a message a user can act on. */
export function friendlyMlError(msg: string): string {
  if (/failed to fetch|networkerror|load failed|err_internet|err_name_not_resolved|http (403|5\d\d)/i.test(msg))
    return tr('The module could not be downloaded (no internet?). Connect to the internet once — it installs by itself and then works offline.') + ` (${msg})`;
  return msg;
}

function call(msg: any, transfer: Transferable[] = [], onProgress?: (stage: string, f: number) => void): Promise<any> {
  const w = getWorker();
  // One smooth, monotonic progress for the whole task (all model files + the work), see core/progress.ts.
  const agg = new OverallProgress(msg.type === 'load' ? 1 : 0.12);
  let workStage = 'Working';
  const emit = () => onProgress?.(agg.stage === 'loading' ? 'Loading the model' : workStage, agg.value());
  const tick = onProgress ? setInterval(emit, 200) : null;
  return new Promise((resolve, reject) => {
    const done = () => { listeners.delete(l); if (tick) clearInterval(tick); };
    const l = (m: any) => {
      if (m.type === 'progress') { workStage = m.stage; agg.work(m.f); emit(); }
      else if (m.type === 'download') { agg.download(String(m.file ?? ''), m.loaded ?? 0, m.total ?? 0); emit(); }
      else if (m.type === 'model-ready') { agg.ready(); emit(); }
      else if (m.type === 'result' || m.type === 'loaded') { if (m.type === 'loaded') agg.download('_', 1, 1); else agg.work(1); emit(); done(); resolve(m); }
      else if (m.type === 'error') { done(); reject(new Error(friendlyMlError(String(m.message)))); }
    };
    listeners.add(l);
    w.postMessage(msg, transfer);
  });
}
export function cancelMl() { worker?.postMessage({ type: 'cancel' }); }

async function ensure(_entry: ModelEntry) { /* every module is enabled; missing files download on first use */ }

export async function downloadModel(entry: ModelEntry, onProgress?: (stage: string, f: number) => void) {
  await setConsent(entry.id, true);
  try { await call({ type: 'load', task: entry.task, model: entry.hf, device: await preferredDevice(), dtype: entry.dtype }, [], onProgress); }
  catch (e) { await setConsent(entry.id, false); throw e; }
}
export async function deleteModel(entry: ModelEntry) {
  await setConsent(entry.id, false);
  try { for (const name of await caches.keys()) { const c = await caches.open(name); for (const req of await c.keys()) if (req.url.includes(entry.hf)) await c.delete(req); } } catch { /* no cache api */ }
}

/** Long films (sound kept in the video file): 16 kHz audio decoded by the analysis, or decoded now. */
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

/** CI self-test of the desktop app: speech recognition and translation through the app's model folder.
 * The audio is a synthetic 2 s signal: it checks that the whole pipeline (feature extractor, encoder, decoder)
 * runs, not recognition quality (that is measured in the browser ML test with real speech). */
export async function mlSelftest(asrIds: string[] = ['whisper-tiny']): Promise<{ asr: Record<string, string>; translation: string; isolated: boolean; ms: Record<string, number> }> {
  const ms: Record<string, number> = {};
  const mt = MODEL_REGISTRY.find(m => m.id === 'opus-mt-en-uk')!;
  const asr: Record<string, string> = {};
  for (const id of asrIds) {
    const e = MODEL_REGISTRY.find(m => m.id === id)!;
    const pcm = new Float32Array(32000).map((_, i) => 0.3 * Math.sin(2 * Math.PI * 220 * i / 16000) * Math.sin(Math.PI * i / 32000));
    const t0 = performance.now();
    const a = await call({ type: 'asr', model: e.hf, device: 'wasm', dtype: e.dtype, language: 'en', items: [{ id: 'x', pcm }] }, [pcm.buffer]);
    ms[id] = Math.round(performance.now() - t0);
    asr[id] = String(a.items[0]?.text ?? '') + ` [threads ${a.stats?.threads ?? '?'}]`;
  }
  const t = await call({ type: 'translate', model: mt.hf, device: 'wasm', dtype: mt.dtype, items: [{ id: 'y', text: 'Good morning, my friend.' }] });
  return { asr, translation: String(t.items[0]?.text ?? ''), isolated: !!(globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated, ms };
}

/** Statistics of the last recognition (windows, lines recognised alone again, time, threads) — diagnostics/CI. */
export let lastAsrStats: { windows: number; retried: number; lines: number; ms: number; threads: number } | null = null;

export async function transcribeCues(entry: ModelEntry, language: string, onProgress?: (s: string, f: number) => void, opts: { pack?: boolean } = {}): Promise<number> {
  await ensure(entry);
  const p = store.state.project!; const items: { id: string; pcm: Float32Array }[] = [];
  const long = p.clips.some(c => byId(p.tracks, c.trackId)?.kind === 'original') ? null : await longFilmAudio(p);
  for (const c of p.cues) if (!c.original.trim()) { const a = cueAudio(p, c.id, long); if (a && a.length > 1600) items.push({ id: c.id, pcm: a }); }
  if (!items.length) { toast('No cues without original text (with Original audio) to transcribe', 'info'); return 0; }
  const r = await call({ type: 'asr', model: entry.hf, device: await preferredDevice(), dtype: entry.dtype, language, items, pack: opts.pack ?? packFor(entry.id) }, items.map(i => i.pcm.buffer), onProgress);
  lastAsrStats = r.stats ?? null;
  let n = 0;
  edit('ASR: transcribe cues', d => { n = applyTexts(d, r.items.map((x: any) => ({ cueId: x.id, text: cleanTranscript(x.text) })), 'original', `ASR (${entry.id}) — review`); });
  return n;
}

export async function translateCues(entry: ModelEntry, onProgress?: (s: string, f: number) => void): Promise<number> {
  await ensure(entry);
  const p = store.state.project!;
  const items = p.cues.filter(c => c.original.trim() && !c.translation.trim()).map(c => ({ id: c.id, text: c.original }));
  if (!items.length) { toast('Nothing to translate (all cues translated or no original text)', 'info'); return 0; }
  const r = await call({ type: 'translate', model: entry.hf, device: await preferredDevice(), dtype: entry.dtype, items }, [], onProgress);
  let n = 0;
  edit('MT: translate cues', d => { n = applyTexts(d, r.items.map((x: any) => ({ cueId: x.id, text: x.text })), 'translation', `MT (${entry.id}) — adapt & approve`); });
  return n;
}

/** Voice embeddings of raw 16 kHz clips (self-test and regrouping). */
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
  const r = await call({ type: 'speaker', model: entry.hf, device: await preferredDevice(), dtype: entry.dtype, items }, items.map(i => i.pcm.buffer), onProgress);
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
