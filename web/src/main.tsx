import { render } from 'preact';
import { App } from './ui/App';
import { installErrorLog } from './app/diagnostics';
installErrorLog();
import { boot, store, runtime, openProject, getMediaBlob } from './app/store';
if (new URLSearchParams(location.search).has('debug')) (window as unknown as { __inkbeat: unknown }).__inkbeat = { store, runtime, openProject, getMediaBlob, ml: () => import('./app/ml') };

if (new URLSearchParams(location.search).has('selftest')) (window as unknown as { __inkbeatMlSelftest: unknown }).__inkbeatMlSelftest = (ids?: string[]) => import('./app/ml').then(m => m.mlSelftest(ids));
if (new URLSearchParams(location.search).has('selftest')) (window as unknown as { __inkbeatNativeSelftest: unknown }).__inkbeatNativeSelftest = (m?: string) => import('./app/ml').then(x => x.nativeSelftest(m));
if (new URLSearchParams(location.search).has('selftest')) (window as unknown as { __inkbeatModulesSelftest: unknown }).__inkbeatModulesSelftest = async () => {
  const mods = await import('./app/modules'); await mods.installAllModules(); const st = await mods.checkModules();
  const ml = await import('./app/ml'); const e = ml.MODEL_REGISTRY.find(m => m.id === 'wavlm-sv')!;
  const pcm = new Float32Array(32000).map((_, i) => 0.2 * Math.sin(2 * Math.PI * 180 * i / 16000));
  const v = await ml.speakerEmbeddings([{ id: 'a', pcm }], e).catch((err: Error) => ({ error: err.message }));
  return { modules: st, speaker: Array.isArray(v) ? v[0]?.vec?.length ?? 0 : v };
};

if (new URLSearchParams(location.search).has('selftest')) (window as unknown as { __inkbeatPipelineBench: unknown }).__inkbeatPipelineBench = (url: string, exportToo = true) => import('./app/pipelinebench').then(m => m.pipelineBench(url, exportToo));

render(<App />, document.getElementById('app')!);
boot();

if ('serviceWorker' in navigator && !new URLSearchParams(location.search).has('embed') && location.protocol !== 'file:'
    && !(window as { inkbeatDesktop?: unknown }).inkbeatDesktop && !(window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.()) {
  navigator.serviceWorker.register('sw.js').catch(() => { });
}
