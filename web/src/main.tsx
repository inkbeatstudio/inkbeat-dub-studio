import { render } from 'preact';
import { App } from './ui/App';
import { boot } from './app/store';

render(<App />, document.getElementById('app')!);
boot();

// Offline shell (PWA). Skipped inside Visual Lab frames.
if ('serviceWorker' in navigator && !new URLSearchParams(location.search).has('embed') && location.protocol !== 'file:'
    && !(window as { inkbeatDesktop?: unknown }).inkbeatDesktop && !(window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.()) {
  // Packaged apps ship their files with the app; a service-worker cache would only risk serving a stale build after an update.
  navigator.serviceWorker.register('sw.js').catch(() => { /* optional */ });
}
