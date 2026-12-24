// Diagnostic report the user can save and send on purpose (nothing is sent automatically).
// Contains versions, device class, timings and recent errors — no media, no texts, no file names.
import { store, runtime } from './store';
import { APP_VERSION, detectPlatform } from './updates';

const errors: { at: string; msg: string }[] = [];
const timings: { at: string; what: string; ms: number; detail?: string }[] = [];
export function noteTiming(what: string, ms: number, detail?: string) { timings.push({ at: new Date().toISOString(), what, ms: Math.round(ms), detail }); if (timings.length > 50) timings.shift(); }

/** Keep the last 30 errors (messages only). */
export function installErrorLog() {
  const push = (msg: string) => { errors.push({ at: new Date().toISOString(), msg: msg.replace(/[\w.-]+\.(mp4|mov|mkv|webm|wav|srt|vtt)/gi, '<file>').slice(0, 300) }); if (errors.length > 30) errors.shift(); };
  addEventListener('error', e => push(String(e.message)));
  addEventListener('unhandledrejection', e => push(String((e as PromiseRejectionEvent).reason?.message ?? (e as PromiseRejectionEvent).reason)));
  const orig = console.error.bind(console);
  console.error = (...a: unknown[]) => { push(a.map(x => x instanceof Error ? x.message : String(x)).join(' ')); orig(...a); };
}

export async function buildReport(): Promise<string> {
  const nav = navigator as Navigator & { deviceMemory?: number; gpu?: unknown };
  const { detectDevice } = await import('./device');
  const dev = await detectDevice().catch(() => null);
  const p = store.state.project;
  const report = {
    app: { version: APP_VERSION, platform: detectPlatform(), ui: store.state.ui, lang: store.state.lang },
    device: { tier: dev?.tier, cores: nav.hardwareConcurrency, memoryGb: nav.deviceMemory, mobile: dev?.mobile, webgpu: dev?.webgpu, userAgent: navigator.userAgent },
    features: { webcodecs: typeof VideoDecoder !== 'undefined', audioEncoder: typeof AudioEncoder !== 'undefined', offscreenCanvas: typeof OffscreenCanvas !== 'undefined', fileSystemAccess: 'showSaveFilePicker' in window, sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined' },
    engine: { wasm: !!runtime.wasm, audioContext: runtime.ctx ? { rate: runtime.ctx.sampleRate, state: runtime.ctx.state, outputLatencyMs: Math.round(runtime.outputLatencySec * 1000) } : null, drift: runtime.drift, pcmMb: Math.round(runtime.pcmBytes / 1e6) },
    project: p ? { durationMin: p.media.find(m => m.kind === 'video') ? +(p.media.find(m => m.kind === 'video')!.durationSec / 60).toFixed(1) : null, cues: p.cues.length, takes: p.takes.length, tracks: p.tracks.length, videoMode: p.video?.audioMode, analysisEngine: p.analysis?.engine } : null,
    lastAnalysis: store.state.lastAuto ? { sec: +store.state.lastAuto.sec.toFixed(1), regions: store.state.lastAuto.regions, voices: store.state.lastAuto.voices, scenes: store.state.lastAuto.scenes } : null,
    timings, errors,
    createdAt: new Date().toISOString(),
  };
  return JSON.stringify(report, null, 2);
}
