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
