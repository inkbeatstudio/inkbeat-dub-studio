'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { resolveAppUrl, mimeFor } = require('../paths');
const root = path.resolve('/srv/web');
test('maps app URLs inside the web root', () => {
  assert.strictEqual(resolveAppUrl(root, 'app://studio/'), path.join(root, 'index.html'));
  assert.strictEqual(resolveAppUrl(root, 'app://studio/ort/ort-wasm-simd-threaded.mjs?x=1'), path.join(root, 'ort', 'ort-wasm-simd-threaded.mjs'));
  assert.strictEqual(resolveAppUrl(root, 'app://studio/fixtures/a%20b.wav'), path.join(root, 'fixtures', 'a b.wav'));
});
test('refuses path traversal', () => {
  for (const u of ['app://studio/..%2F..%2Fetc%2Fpasswd', 'app://studio/%2E%2E/%2E%2E/secret', 'app://studio/a/../../../x']) {
    const r = resolveAppUrl(root, u);
    assert.ok(r === null || r.startsWith(root + path.sep), `${u} -> ${r}`);
  }
});
test('mime types', () => {
  assert.strictEqual(mimeFor('a.wasm'), 'application/wasm');
  assert.strictEqual(mimeFor('a.mjs'), 'text/javascript; charset=utf-8');
  assert.strictEqual(mimeFor('a.unknown'), 'application/octet-stream');
});
