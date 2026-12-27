'use strict';
// Optional AI models live next to the app: <install folder>/models (the folder chosen in the
// installer). If that folder is not writable (e.g. installed into Program Files without admin
// rights), they go to the per-user app data folder instead. Model files are fetched through the app's
// own protocol (app://studio/__hf/...), so the web code (also in workers) needs no special access.
const path = require('path');
const fs = require('fs');

const HF = 'https://huggingface.co/';

function canWrite(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); const t = path.join(dir, `.write-test-${process.pid}`); fs.writeFileSync(t, 'x'); fs.unlinkSync(t); return true; } catch { return false; }
}

/** Where models are stored: next to the executable if possible. */
function modelsDir(exePath, userData, platform = process.platform) {
  // macOS: the executable lives inside the .app bundle, which an update replaces as a whole, so models
  // go to Application Support. Linux AppImage runs from a read-only mount and falls back by itself.
  if (platform === 'darwin' || /\.app[\/]Contents[\/]/.test(exePath)) return { dir: path.join(userData, 'models'), nextToApp: false };
  const nextToApp = path.join(path.dirname(exePath), 'models');
  return canWrite(nextToApp) ? { dir: nextToApp, nextToApp: true } : { dir: path.join(userData, 'models'), nextToApp: false };
}

/** app://studio/__hf/<repo>/resolve/<rev>/<file> -> { remote, local } or null (also blocks path escapes). */
function mapModelUrl(url, root) {
  let u; try { u = new URL(url); } catch { return null; }
  if (!u.pathname.startsWith('/__hf/')) return null;
  const rel = decodeURIComponent(u.pathname.slice('/__hf/'.length));
  if (!rel || rel.split('/').some(seg => seg === '..' || seg === '' || seg.includes('\\'))) return null;
  const local = path.resolve(root, 'hf', ...rel.split('/'));
  if (!local.startsWith(path.resolve(root, 'hf') + path.sep)) return null;
  return { remote: HF + rel.split('/').map(encodeURIComponent).join('/') + u.search, local };
}

/** Serve a model file from disk, or download it once (streamed to the page and to disk at the same time). */
/** First stored copy of a model file: the read-only models shipped with the installer, then the writable folder. */
async function storedPath(rel, roots) {
  for (const r of roots) {
    const p = path.resolve(r, 'hf', ...rel.split('/'));
    try { const st = await fs.promises.stat(p); if (st.isFile() && st.size > 0) return p; } catch { /* next */ }
  }
  return null;
}

/** roots: [bundled, writable] or a single writable folder. Header x-inkbeat-local-only: 1 → 404 instead of downloading
 * (module status check); offline=true never uses the network (CI check that the bundled models are complete). */
async function serveModel(req, rootOrRoots, fetchImpl, offline = false) {
  const roots = Array.isArray(rootOrRoots) ? rootOrRoots : [rootOrRoots];
  const root = roots[roots.length - 1];
  const m = mapModelUrl(req.url, root);
  if (!m) return new Response('Forbidden', { status: 403 });
  const rel = path.relative(path.resolve(root, 'hf'), m.local).split(path.sep).join('/');
  const local = await storedPath(rel, roots);
  if (local && local !== m.local) m.local = local;      // serve the bundled copy
  const localOnly = req.headers?.get?.('x-inkbeat-local-only') === '1';
  if (!local && (localOnly || offline)) return new Response('Not stored', { status: 404 });
  // Range requests (transformers.js asks for byte 0 to learn whether a file exists and its size): answered from
  // the stored file, or passed to Hugging Face without storing anything.
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers?.get?.('range') || '');
  if (range) {
    try {
      const st = await fs.promises.stat(m.local);
      if (st.isFile() && st.size > 0) {
        const a = Number(range[1]), b = Math.min(st.size - 1, range[2] ? Number(range[2]) : st.size - 1);
        if (a > b) return new Response('', { status: 416, headers: { 'Content-Range': `bytes */${st.size}` } });
        const buf = Buffer.alloc(b - a + 1);
        const fh = await fs.promises.open(m.local, 'r');
        try { await fh.read(buf, 0, buf.length, a); } finally { await fh.close(); }
        return new Response(buf, { status: 206, headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(buf.length), 'Content-Range': `bytes ${a}-${b}/${st.size}`, 'Access-Control-Allow-Origin': '*' } });
      }
    } catch { /* not stored yet */ }
    const r = await fetchImpl(m.remote, { headers: { Range: range[0] } });
    const headers = { 'Access-Control-Allow-Origin': '*' };
    for (const h of ['content-type', 'content-length', 'content-range']) { const v = r.headers.get(h); if (v) headers[h] = v; }
    return new Response(r.ok ? await r.arrayBuffer() : `Model request failed: HTTP ${r.status}`, { status: r.status, headers });
  }
  try {
    const st = await fs.promises.stat(m.local);
    if (st.isFile() && st.size > 0) {
      return new Response(fs.createReadStream(m.local), { status: 200, headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(st.size), 'Access-Control-Allow-Origin': '*' } });
    }
  } catch { /* not downloaded yet */ }
  const r = await fetchImpl(m.remote);
  if (!r.ok || !r.body) return new Response(`Model download failed: HTTP ${r.status}`, { status: r.status || 502 });
  await fs.promises.mkdir(path.dirname(m.local), { recursive: true });
  const tmp = `${m.local}.part`;
  const out = fs.createWriteStream(tmp);
  const reader = r.body.getReader();
  const body = new ReadableStream({
    async pull(ctl) {
      const { done, value } = await reader.read();
      if (done) {
        await new Promise(res => out.end(res));
        await fs.promises.rename(tmp, m.local).catch(() => {});
        ctl.close(); return;
      }
      out.write(Buffer.from(value)); ctl.enqueue(value);
    },
    cancel() { out.destroy(); fs.promises.unlink(tmp).catch(() => {}); },
  });
  const headers = { 'Content-Type': 'application/octet-stream', 'Access-Control-Allow-Origin': '*' };
  const len = r.headers.get('content-length'); if (len) headers['Content-Length'] = len;
  return new Response(body, { status: 200, headers });
}

/** Total size of stored models (bytes). */
function dirSize(dir) {
  let n = 0;
  try { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); n += e.isDirectory() ? dirSize(p) : fs.statSync(p).size; } } catch { /* missing */ }
  return n;
}

module.exports = { modelsDir, mapModelUrl, serveModel, dirSize, canWrite, storedPath };
