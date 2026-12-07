import { render } from 'preact';
import { App } from './ui/App';
import { boot } from './app/store';

render(<App />, document.getElementById('app')!);
boot();

// Offline shell (PWA). Skipped inside Visual Lab frames.
if ('serviceWorker' in navigator && !new URLSearchParams(location.search).has('embed') && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => { /* optional */ });
}
