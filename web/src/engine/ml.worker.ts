// Optional ML worker (transformers.js, Apache-2.0). Models are downloaded from
// the Hugging Face hub only after explicit user consent and cached by the
// browser (Cache Storage). Runs single-threaded WASM or WebGPU when available.
import { pipeline, env, AutoProcessor, AutoModel, RawAudio } from '@huggingface/transformers';
import { redirectingFetch } from '../core/modelhost';
import { packItems, buildWindow, assignChunks } from '../core/asrpack';

env.allowLocalModels = false;
env.useBrowserCache = true;
try {
  const wasm = (env.backends as any).onnx.wasm;
  // The ONNX runtime ships with the app (ort-ml/), so recognition works without internet (the library would
  // otherwise load it from a CDN).
  wasm.wasmPaths = new URL('ort-ml/', self.location.href).href;
  // Multithreaded when the page is cross-origin isolated (desktop app); one core is left for the interface.
  const cores = (self.navigator as Navigator).hardwareConcurrency || 2;
  wasm.numThreads = (self as unknown as { crossOriginIsolated?: boolean }).crossOriginIsolated ? Math.max(1, Math.min(6, cores - 1)) : 1;
} catch { /* older builds */ }

type Task = 'asr' | 'translate' | 'speaker';
const loaded: Record<string, any> = {};
const post = (m: unknown) => (self as unknown as Worker).postMessage(m);
let cancelled = false;

async function load(task: Task, model: string, device: 'webgpu' | 'wasm', dtype: string) {
  const key = `${task}:${model}`;
  if (loaded[key]) { post({ type: 'model-ready', model }); return loaded[key]; }
  // One model per task in memory: switching the accuracy level frees the previous model.
  for (const k of Object.keys(loaded)) if (k.startsWith(task + ':')) { try { await (loaded[k].dispose ?? loaded[k].net?.dispose)?.call(loaded[k].net ?? loaded[k]); } catch { /* ignore */ } delete loaded[k]; }
  post({ type: 'loading', model });
  const progress_callback = (p: any) => { if (p.status === 'progress' || p.status === 'done') post({ type: 'download', model, file: p.file, loaded: p.loaded ?? 0, total: p.total ?? 0, status: p.status }); };
  if (task === 'speaker') {
    const processor = await AutoProcessor.from_pretrained(model, { progress_callback } as any);
    const net = await AutoModel.from_pretrained(model, { device, dtype, progress_callback } as any);
    loaded[key] = { processor, net };
  } else {
    loaded[key] = await pipeline(task === 'asr' ? 'automatic-speech-recognition' : 'translation', model, { device, dtype, progress_callback } as any);
  }
  post({ type: 'model-ready', model });
  return loaded[key];
}

self.onmessage = async (ev: MessageEvent) => {
  const m = ev.data;
  try {
    if (m.type === 'cancel') { cancelled = true; return; }
    if (m.type === 'config') { if (m.remoteHost) { env.fetch = redirectingFetch(env.fetch, m.remoteHost); env.useBrowserCache = false; } return; }
    if (m.type === 'load') { await load(m.task, m.model, m.device, m.dtype); post({ type: 'loaded', model: m.model }); return; }
    cancelled = false;
    if (m.type === 'asr') {
      const pipe = await load('asr', m.model, m.device, m.dtype);
      const items = m.items as { id: string; pcm: Float32Array }[];
      const pcm = new Map(items.map(i => [i.id, i.pcm]));
      const texts = new Map<string, string>();
      const opts = { language: m.language || undefined, task: 'transcribe' };
      const totalSec = items.reduce((n, i) => n + i.pcm.length, 0) / 16000 || 1;
      let doneSec = 0;
      const step = (sec: number) => { doneSec += sec; post({ type: 'progress', f: Math.min(1, doneSec / totalSec), stage: 'ASR' }); };
      const alone = async (id: string) => {
        const x = pcm.get(id)!;
        const r = await pipe(x, { ...opts, chunk_length_s: 30 });
        texts.set(id, (Array.isArray(r) ? r.map((y: any) => y.text).join(' ') : r.text).trim());
      };
      const t0 = performance.now(); let windows = 0, retried = 0;
      for (const w of (m.pack === false ? items.map(i => ({ items: [{ id: i.id, start: 0, end: i.pcm.length / 16000 }], samples: i.pcm.length })) : packItems(items.map(i => ({ id: i.id, samples: i.pcm.length })), 16000))) {
        if (cancelled) break;
        windows++;
        const sec = w.items.reduce((n, it) => n + (it.end - it.start), 0);
        if (w.items.length === 1) { await alone(w.items[0].id); step(sec); continue; }
        const r = await pipe(buildWindow(w, pcm, 16000), { ...opts, return_timestamps: true });
        const chunks = ((Array.isArray(r) ? r[0] : r).chunks ?? []).map((c: any) => ({ start: c.timestamp?.[0] ?? 0, end: c.timestamp?.[1] ?? null, text: c.text ?? '' }));
        const { texts: got, ambiguous } = assignChunks(w, chunks, w.samples / 16000);
        for (const [id, tx] of got) if (!ambiguous.has(id)) texts.set(id, tx);
        // Safety net: lines whose text was split across two lines, or that got no text although long enough.
        for (const it of w.items) if (ambiguous.has(it.id) || (!texts.has(it.id) && it.end - it.start > 1.2)) { if (cancelled) break; retried++; await alone(it.id); }
        step(sec);
      }
      const out = items.filter(i => texts.has(i.id)).map(i => ({ id: i.id, text: texts.get(i.id)! }));
      post({ type: 'result', kind: 'asr', items: out, cancelled, stats: { windows, retried, lines: items.length, ms: Math.round(performance.now() - t0), threads: (env.backends as any).onnx?.wasm?.numThreads ?? 1 } });
    } else if (m.type === 'translate') {
      const pipe = await load('translate', m.model, m.device, m.dtype);
      const out: { id: string; text: string }[] = [];
      const items = m.items as { id: string; text: string }[];
      const opts = m.srcLang ? { src_lang: m.srcLang, tgt_lang: m.tgtLang } : {};
      // Batches of 8 lines: one model call instead of eight (falls back to one by one if a batch fails).
      for (let i = 0; i < items.length && !cancelled; i += 8) {
        const batch = items.slice(i, i + 8);
        let texts: string[];
        try {
          const r = await pipe(batch.map(b => b.text), opts);
          texts = (Array.isArray(r) ? r : [r]).map((x: any) => (Array.isArray(x) ? x[0] : x).translation_text);
          if (texts.length !== batch.length) throw new Error('batch size mismatch');
        } catch {
          texts = [];
          for (const b of batch) { const r = await pipe(b.text, opts); texts.push((Array.isArray(r) ? r[0] : r).translation_text); }
        }
        batch.forEach((b, k) => out.push({ id: b.id, text: texts[k] }));
        post({ type: 'progress', f: Math.min(1, (i + batch.length) / items.length), stage: 'Translation' });
      }
      post({ type: 'result', kind: 'translate', items: out, cancelled });
    } else if (m.type === 'speaker') {
      const { processor, net } = await load('speaker', m.model, m.device, m.dtype);
      const out: { id: string; vec: number[] }[] = [];
      for (const [i, item] of (m.items as { id: string; pcm: Float32Array }[]).entries()) {
        if (cancelled) break;
        const inputs = await processor(item.pcm);
        const r = await net(inputs);
        out.push({ id: item.id, vec: Array.from((r.embeddings ?? r.last_hidden_state).data as Float32Array) });
        post({ type: 'progress', f: (i + 1) / m.items.length, stage: 'Voice embeddings' });
      }
      post({ type: 'result', kind: 'speaker', items: out, cancelled });
    }
  } catch (e) {
    post({ type: 'error', message: String((e as Error)?.message ?? e) });
  }
};
export type { RawAudio };
