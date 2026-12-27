'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { mapModelUrl, serveModel, modelsDir } = require('../models');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-models-'));

test('maps app model URLs to Hugging Face and to a file under models/hf', () => {
  const m = mapModelUrl('app://studio/__hf/onnx-community/whisper-tiny/resolve/main/onnx/encoder_model_quantized.onnx', root);
  assert.strictEqual(m.remote, 'https://huggingface.co/onnx-community/whisper-tiny/resolve/main/onnx/encoder_model_quantized.onnx');
  assert.strictEqual(m.local, path.join(root, 'hf', 'onnx-community', 'whisper-tiny', 'resolve', 'main', 'onnx', 'encoder_model_quantized.onnx'));
});
test('refuses traversal and other paths', () => {
  assert.strictEqual(mapModelUrl('app://studio/__hf/../../etc/passwd', root), null);
  assert.strictEqual(mapModelUrl('app://studio/__hf/a/%2E%2E/%2E%2E/x', root), null);
  assert.strictEqual(mapModelUrl('app://studio/index.html', root), null);
});
test('downloads once (streamed to disk), then serves from disk without network', async () => {
  let calls = 0;
  const payload = new Uint8Array(300000).map((_, i) => i & 255);
  const fakeFetch = async () => { calls++; return new Response(payload, { status: 200, headers: { 'content-length': String(payload.length) } }); };
  const url = 'app://studio/__hf/x/model/resolve/main/m.onnx';
  const a = new Uint8Array(await (await serveModel({ url }, root, fakeFetch)).arrayBuffer());
  assert.deepStrictEqual(a, payload);
  const onDisk = fs.readFileSync(path.join(root, 'hf', 'x', 'model', 'resolve', 'main', 'm.onnx'));
  assert.strictEqual(onDisk.length, payload.length);
  const b = new Uint8Array(await (await serveModel({ url }, root, async () => { throw new Error('network must not be used'); })).arrayBuffer());
  assert.deepStrictEqual(b, payload);
  assert.strictEqual(calls, 1);
});
test('models go next to the app when writable', () => {
  const exe = path.join(root, 'app', 'INKBEAT.exe');
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  assert.deepStrictEqual(modelsDir(exe, path.join(root, 'ud'), 'win32'), { dir: path.join(root, 'app', 'models'), nextToApp: true });
});

test('macOS keeps models outside the .app bundle (an update replaces the bundle)', () => {
  const ud = path.join(os.tmpdir(), 'ib-ud');
  const exe = '/Applications/INKBEAT DUB STUDIO.app/Contents/MacOS/INKBEAT DUB STUDIO';
  assert.deepStrictEqual(modelsDir(exe, ud, 'darwin'), { dir: path.join(ud, 'models'), nextToApp: false });
  assert.deepStrictEqual(modelsDir(exe, ud, 'linux'), { dir: path.join(ud, 'models'), nextToApp: false });
});

test('Range requests: from the stored file, or passed to the hub without storing (existence check of transformers.js)', async () => {
  const url = 'app://studio/__hf/x/model/resolve/main/m.onnx';   // stored by the test above
  const req = (u) => ({ url: u, headers: new Headers({ Range: 'bytes=0-0' }) });
  const r1 = await serveModel(req(url), root, async () => { throw new Error('network must not be used'); });
  assert.strictEqual(r1.status, 206);
  assert.strictEqual(r1.headers.get('content-range'), 'bytes 0-0/300000');
  assert.deepStrictEqual([...new Uint8Array(await r1.arrayBuffer())], [0]);
  let seen = null;
  const hub = async (u, init) => { seen = init?.headers?.Range; return u.endsWith('preprocessor_config.json')
    ? new Response('{', { status: 206, headers: { 'content-range': 'bytes 0-0/356', 'content-length': '1' } })
    : new Response('Entry not found', { status: 404 }); };
  const r2 = await serveModel(req('app://studio/__hf/onnx-community/whisper-tiny/resolve/main/preprocessor_config.json'), root, hub);
  assert.strictEqual(r2.status, 206); assert.strictEqual(seen, 'bytes=0-0'); assert.strictEqual(r2.headers.get('content-range'), 'bytes 0-0/356');
  assert.strictEqual(fs.existsSync(path.join(root, 'hf', 'onnx-community', 'whisper-tiny', 'resolve', 'main', 'preprocessor_config.json')), false);
  const r3 = await serveModel(req('app://studio/__hf/onnx-community/whisper-tiny/resolve/main/processor_config.json'), root, hub);
  assert.strictEqual(r3.status, 404);
});

test('bundled models are served first, local-only status checks and offline mode never download', async () => {
  const bundled = path.join(root, 'bundled'), user = path.join(root, 'user');
  const f = path.join(bundled, 'hf', 'onnx-community', 'whisper-tiny', 'resolve', 'main', 'config.json');
  fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '{"bundled":true}');
  const noNet = async () => { throw new Error('network must not be used'); };
  const r = await serveModel({ url: 'app://studio/__hf/onnx-community/whisper-tiny/resolve/main/config.json' }, [bundled, user], noNet);
  assert.strictEqual(await r.text(), '{"bundled":true}');
  assert.strictEqual(fs.existsSync(path.join(user, 'hf', 'onnx-community', 'whisper-tiny', 'resolve', 'main', 'config.json')), false);
  const ro = (u) => ({ url: u, headers: new Headers({ 'x-inkbeat-local-only': '1', Range: 'bytes=0-0' }) });
  assert.strictEqual((await serveModel(ro('app://studio/__hf/onnx-community/whisper-tiny/resolve/main/config.json'), [bundled, user], noNet)).status, 206);
  assert.strictEqual((await serveModel(ro('app://studio/__hf/x/y/resolve/main/missing.onnx'), [bundled, user], noNet)).status, 404);
  assert.strictEqual((await serveModel({ url: 'app://studio/__hf/x/y/resolve/main/missing.onnx' }, [bundled, user], noNet, true)).status, 404);
});
