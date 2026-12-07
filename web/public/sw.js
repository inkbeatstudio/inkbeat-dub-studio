// INKBEAT service worker: network-first for the app shell with cache fallback,
// so the workbench opens offline after the first visit. Project data lives in
// IndexedDB and is never touched here.
const CACHE = 'inkbeat-shell-__BUILD__';
const SHELL = ['./', 'index.html', 'app.js', 'worklet.js', 'styles.css', 'ib_engine.wasm', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(fetch(req).then(res => {
    if (res.ok && SHELL.some(s => req.url.endsWith(s.replace('./', '/')) || req.url.endsWith('/' + s))) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
