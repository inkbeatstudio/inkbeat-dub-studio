// Optional ML worker (transformers.js, Apache-2.0). Models are downloaded from
// the Hugging Face hub only after explicit user consent and cached by the
// browser (Cache Storage). Runs single-threaded WASM or WebGPU when available.
import { pipeline, env, AutoProcessor, AutoModel, RawAudio } from '@huggingface/transformers';
import { redirectingFetch } from '../core/modelhost';

env.allowLocalModels = false;
env.useBrowserCache = true;
try { (env.backends as any).onnx.wasm.numThreads = 1; } catch { /* older builds */ }

type Task = 'asr' | 'translate' | 'speaker';
const loaded: Record<string, any> = {};
const post = (m: unknown) => (self as unknown as Worker).postMessage(m);
let cancelled = false;

async function load(task: Task, model: string, device: 'webgpu' | 'wasm', dtype: string) {
  const key = `${task}:${model}`;
  if (loaded[key]) return loaded[key];
  const progress_callback = (p: any) => { if (p.status === 'progress' || p.status === 'done') post({ type: 'download', model, file: p.file, loaded: p.loaded ?? 0, total: p.total ?? 0, status: p.status }); };
  if (task === 'speaker') {
    const processor = await AutoProcessor.from_pretrained(model, { progress_callback } as any);
    const net = await AutoModel.from_pretrained(model, { device, dtype, progress_callback } as any);
    loaded[key] = { processor, net };
  } else {
    loaded[key] = await pipeline(task === 'asr' ? 'automatic-speech-recognition' : 'translation', model, { device, dtype, progress_callback } as any);
  }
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
      const out: { id: string; text: string }[] = [];
      for (const [i, item] of (m.items as { id: string; pcm: Float32Array }[]).entries()) {
        if (cancelled) break;
        const r = await pipe(item.pcm, { language: m.language || undefined, task: 'transcribe', chunk_length_s: 30 });
        out.push({ id: item.id, text: Array.isArray(r) ? r.map((x: any) => x.text).join(' ') : r.text });
        post({ type: 'progress', f: (i + 1) / m.items.length, stage: 'ASR' });
      }
      post({ type: 'result', kind: 'asr', items: out, cancelled });
    } else if (m.type === 'translate') {
      const pipe = await load('translate', m.model, m.device, m.dtype);
      const out: { id: string; text: string }[] = [];
      for (const [i, item] of (m.items as { id: string; text: string }[]).entries()) {
        if (cancelled) break;
        const r = await pipe(item.text, m.srcLang ? { src_lang: m.srcLang, tgt_lang: m.tgtLang } : {});
        out.push({ id: item.id, text: (Array.isArray(r) ? r[0] : r).translation_text });
        post({ type: 'progress', f: (i + 1) / m.items.length, stage: 'Translation' });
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
