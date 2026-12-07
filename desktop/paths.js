'use strict';
// Pure helpers for the app:// protocol (unit-tested without Electron).
const path = require('path');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm', '.onnx': 'application/octet-stream', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.webm': 'video/webm', '.wav': 'audio/wav', '.srt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
};

/** Map an app://studio/... URL to a file inside root; null if it escapes root. */
function resolveAppUrl(root, url) {
  let p;
  try { p = decodeURIComponent(new URL(url).pathname); } catch { return null; }
  if (p === '/' || p === '') p = '/index.html';
  const full = path.resolve(root, '.' + path.posix.normalize(p));
  const rel = path.relative(root, full);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return full;
}

function mimeFor(file) { return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream'; }

module.exports = { resolveAppUrl, mimeFor };
