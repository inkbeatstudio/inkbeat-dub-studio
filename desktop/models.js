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
async function serveModel(req, root, fetchImpl) {
  const m = mapModelUrl(req.url, root);
  if (!m) return new Response('Forbidden', { status: 403 });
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

module.exports = { modelsDir, mapModelUrl, serveModel, dirSize, canWrite };
