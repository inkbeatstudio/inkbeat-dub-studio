const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const MODELS = { 'whisper-tiny': 'ggml-tiny-q8_0.bin', 'whisper-base': 'ggml-base-q8_0.bin', 'whisper-small': 'ggml-small-q8_0.bin' };

function binaryName(platform = process.platform) { return platform === 'win32' ? 'whisper-server.exe' : 'whisper-server'; }

function findEngine(resourcesDir, modelsDirs, platform = process.platform) {
  const bin = path.join(resourcesDir, 'whisper', binaryName(platform));
  if (!fs.existsSync(bin)) return null;
  const models = {};
  for (const [id, file] of Object.entries(MODELS)) {
    for (const d of modelsDirs) { const p = path.join(d, 'ggml', file); if (fs.existsSync(p) && fs.statSync(p).size > 1e6) { models[id] = p; break; } }
  }
  return Object.keys(models).length ? { bin, models } : null;
}

function threadsFor(cores = os.cpus().length) { return Math.max(1, Math.min(8, cores > 2 ? cores - 1 : cores)); }

function wavBytes(f32) {
  const n = f32.length, buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(f32[i] * 32767))), 44 + i * 2);
  return buf;
}

function freePort() {
  return new Promise((res, rej) => { const s = net.createServer(); s.unref(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
}

class NativeAsr {
  constructor(engine, opts = {}) { this.engine = engine; this.threads = opts.threads ?? threadsFor(); this.server = null; this.queue = Promise.resolve(); this.fetch = opts.fetch ?? fetch; this.spawn = opts.spawn ?? spawn; }

  info() { return { available: !!this.engine, models: Object.keys(this.engine?.models ?? {}), threads: this.threads }; }

  async start(modelId) {
    if (this.server && this.server.model === modelId && !this.server.dead) return this.server;
    this.stop();
    const model = this.engine.models[modelId];
    if (!model) throw new Error(`native model ${modelId} is not installed`);
    const port = await freePort();
    const proc = this.spawn(this.engine.bin, ['-m', model, '--host', '127.0.0.1', '--port', String(port), '-t', String(this.threads), '-l', 'auto'],
      { cwd: path.dirname(this.engine.bin), stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let log = '';
    proc.stderr?.on('data', d => { log = (log + d).slice(-4000); });
    const server = { model: modelId, port, proc, dead: false, log: () => log };
    proc.on('exit', () => { server.dead = true; });
    this.server = server;
    const t0 = Date.now();
    while (Date.now() - t0 < 60000) {
      if (server.dead) throw new Error(`native recognition engine stopped: ${log.slice(-300)}`);
      try { const r = await this.fetch(`http://127.0.0.1:${port}/health`); if (r.ok) return server; } catch { }
      await new Promise(r => setTimeout(r, 150));
    }
    this.stop();
    throw new Error('native recognition engine did not start in 60 s');
  }

  transcribe(modelId, pcm, language) {
    const job = this.queue.then(async () => {
      const s = await this.start(modelId);
      const form = new FormData();
      form.append('file', new Blob([wavBytes(pcm)], { type: 'audio/wav' }), 'line.wav');
      form.append('response_format', 'verbose_json');
      form.append('temperature', '0.0');
      form.append('language', language || 'auto');
      const r = await this.fetch(`http://127.0.0.1:${s.port}/inference`, { method: 'POST', body: form });
      if (!r.ok) throw new Error(`native recognition failed: HTTP ${r.status}`);
      const j = await r.json();
      return { text: String(j.text ?? '').trim(), segments: (j.segments ?? []).map(x => ({ start: Number(x.start) || 0, end: Number(x.end) || 0, text: String(x.text ?? '') })), language: j.language };
    });
    this.queue = job.catch(() => {});
    return job;
  }

  stop() { if (this.server) { try { this.server.proc.kill(); } catch { } this.server = null; } }
}

module.exports = { NativeAsr, findEngine, wavBytes, threadsFor, binaryName, MODELS };
