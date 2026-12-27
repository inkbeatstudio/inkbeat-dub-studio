import { render } from 'preact';
import { App } from './ui/App';
import { installErrorLog } from './app/diagnostics';
installErrorLog();
import { boot, store, runtime, openProject, getMediaBlob } from './app/store';
// Read-only state access for automated tests and benchmarks (?debug=1 only).
if (new URLSearchParams(location.search).has('debug')) (window as unknown as { __inkbeat: unknown }).__inkbeat = { store, runtime, openProject, getMediaBlob, ml: () => import('./app/ml') };

if (new URLSearchParams(location.search).has('selftest')) (window as unknown as { __inkbeatMlSelftest: unknown }).__inkbeatMlSelftest = (ids?: string[]) => import('./app/ml').then(m => m.mlSelftest(ids));
if (new URLSearchParams(location.search).has('selftest')) (window as unknown as { __inkbeatModulesSelftest: unknown }).__inkbeatModulesSelftest = async () => {
  const mods = await import('./app/modules'); await mods.installAllModules(); const st = await mods.checkModules();
  const ml = await import('./app/ml'); const e = ml.MODEL_REGISTRY.find(m => m.id === 'wavlm-sv')!;
  const pcm = new Float32Array(32000).map((_, i) => 0.2 * Math.sin(2 * Math.PI * 180 * i / 16000));
  const v = await ml.speakerEmbeddings([{ id: 'a', pcm }], e).catch((err: Error) => ({ error: err.message }));
  return { modules: st, speaker: Array.isArray(v) ? v[0]?.vec?.length ?? 0 : v };
};

render(<App />, document.getElementById('app')!);
boot();

// Offline shell (PWA). Skipped inside Visual Lab frames.
if ('serviceWorker' in navigator && !new URLSearchParams(location.search).has('embed') && location.protocol !== 'file:'
    && !(window as { inkbeatDesktop?: unknown }).inkbeatDesktop && !(window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.()) {
  // Packaged apps ship their files with the app; a service-worker cache would only risk serving a stale build after an update.
  navigator.serviceWorker.register('sw.js').catch(() => { /* optional */ });
}
