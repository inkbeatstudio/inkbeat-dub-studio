const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { NativeAsr, findEngine, wavBytes, threadsFor, binaryName } = require('../native-asr');

test('WAV encoding: 16 kHz mono 16-bit with a correct header and clipped samples', () => {
  const b = wavBytes(Float32Array.from([0, 0.5, -1.5, 1]));
  assert.strictEqual(b.toString('ascii', 0, 4), 'RIFF');
  assert.strictEqual(b.readUInt32LE(24), 16000);
  assert.strictEqual(b.readUInt32LE(40), 8);
  assert.deepStrictEqual([0, 1, 2, 3].map(i => b.readInt16LE(44 + i * 2)), [0, 16384, -32768, 32767]);
});

test('threads: one core stays with the interface, at most 8', () => {
  assert.strictEqual(threadsFor(2), 2); assert.strictEqual(threadsFor(4), 3); assert.strictEqual(threadsFor(32), 8);
});

test('engine is found only with the binary and at least one model', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-asr-'));
  const res = path.join(root, 'res'), mod = path.join(root, 'models');
  assert.strictEqual(findEngine(res, [mod]), null);
  fs.mkdirSync(path.join(res, 'whisper'), { recursive: true }); fs.writeFileSync(path.join(res, 'whisper', binaryName()), 'x');
  assert.strictEqual(findEngine(res, [mod]), null);
  fs.mkdirSync(path.join(mod, 'ggml'), { recursive: true }); fs.writeFileSync(path.join(mod, 'ggml', 'ggml-base-q8_0.bin'), Buffer.alloc(2e6));
  const e = findEngine(res, [path.join(root, 'none'), mod]);
  assert.deepStrictEqual(Object.keys(e.models), ['whisper-base']);
});

test('requests run one at a time through one server per model; segments are parsed', async () => {
  const spawned = [];
  const fakeSpawn = (bin, args) => { const p = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => p.emit('exit'); spawned.push(args); return p; };
  let active = 0, maxActive = 0;
  const fakeFetch = async (url, init) => {
    if (url.endsWith('/health')) return { ok: true };
    active++; maxActive = Math.max(maxActive, active); await new Promise(r => setTimeout(r, 20)); active--;
    assert.ok(init.body instanceof FormData);
    assert.ok(['auto', 'en'].includes(init.body.get('language')));
    return { ok: true, json: async () => ({ text: ' Hello there. ', segments: [{ start: 1.0, end: 2.5, text: ' Hello there.' }] }) };
  };
  const asr = new NativeAsr({ bin: '/x/whisper-server', models: { 'whisper-base': '/m/base.bin' } }, { threads: 3, fetch: fakeFetch, spawn: fakeSpawn });
  const pcm = new Float32Array(16000);
  const rs = await Promise.all([asr.transcribe('whisper-base', pcm, ''), asr.transcribe('whisper-base', pcm, ''), asr.transcribe('whisper-base', pcm, 'en')]);
  assert.strictEqual(spawned.length, 1);
  assert.ok(spawned[0].includes('-t') && spawned[0].includes('3'));
  assert.strictEqual(maxActive, 1);
  assert.deepStrictEqual(rs[0], { text: 'Hello there.', segments: [{ start: 1, end: 2.5, text: ' Hello there.' }], language: undefined });
  await assert.rejects(asr.transcribe('whisper-small', pcm, ''), /not installed/);
  asr.stop();
});
