import { render } from 'preact';
import { App } from './ui/App';
import { installErrorLog } from './app/diagnostics';
installErrorLog();
import { boot, store, runtime, openProject, getMediaBlob } from './app/store';
// Read-only state access for automated tests and benchmarks (?debug=1 only).
if (new URLSearchParams(location.search).has('debug')) (window as unknown as { __inkbeat: unknown }).__inkbeat = { store, runtime, openProject, getMediaBlob };

if (new URLSearchParams(location.search).has('selftest')) (window as unknown as { __inkbeatMlSelftest: unknown }).__inkbeatMlSelftest = () => import('./app/ml').then(m => m.mlSelftest());

render(<App />, document.getElementById('app')!);
boot();

// Offline shell (PWA). Skipped inside Visual Lab frames.
if ('serviceWorker' in navigator && !new URLSearchParams(location.search).has('embed') && location.protocol !== 'file:'
    && !(window as { inkbeatDesktop?: unknown }).inkbeatDesktop && !(window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.()) {
  // Packaged apps ship their files with the app; a service-worker cache would only risk serving a stale build after an update.
  navigator.serviceWorker.register('sw.js').catch(() => { /* optional */ });
}
