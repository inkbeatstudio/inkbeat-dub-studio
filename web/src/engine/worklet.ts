// AudioWorklet processors.
//  - ib-engine: runs the shared C++ engine (wasm) block by block; it is the
//    transport master clock (sample counter).
//  - ib-recorder: captures raw float PCM from the input (no lossy codec) in
//    4096-frame chunks stamped with the AudioContext frame of the first sample.
import { IbWasm, IbEngine } from './wasm';
import { applyGraph, Graph } from './graph';

declare const sampleRate: number;
declare const currentFrame: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor { port: MessagePort; constructor(); }

class EngineProcessor extends AudioWorkletProcessor {
  private eng?: IbEngine;
  private buffers = new Map<string, number>();
  private graph?: Graph;
  private playing = false;
  private pos = 0;
  private loop: { start: number; end: number } | null = null;
  private stopAt = -1;
  private L = new Float32Array(128);
  private R = new Float32Array(128);
  private tick = 0;

  constructor() {
    super();
    this.port.onmessage = (ev: MessageEvent) => this.onMessage(ev.data);
  }
  private async onMessage(m: any) {
    try {
      switch (m.type) {
        case 'init': {
          const w = await IbWasm.fromBytes(m.module);
          this.eng = w.createEngine(sampleRate, 128);
          this.port.postMessage({ type: 'ready', sampleRate, heap: w.x.ib_heap_used() });
          break;
        }
        case 'load': {
          if (!this.eng) return;
          const old = this.buffers.get(m.mediaId);
          if (old !== undefined) this.eng.freeBuffer(old);
          this.buffers.set(m.mediaId, this.eng.loadBuffer(m.channels));
          if (this.graph) applyGraph(this.eng, this.graph, id => this.buffers.get(id));
          this.port.postMessage({ type: 'loaded', mediaId: m.mediaId, heap: this.eng.w.x.ib_heap_used() });
          break;
        }
        case 'unload': {
          const b = this.buffers.get(m.mediaId);
          if (b !== undefined && this.eng) { this.eng.freeBuffer(b); this.buffers.delete(m.mediaId); }
          break;
        }
        case 'graph':
          this.graph = m.graph;
          if (this.eng) applyGraph(this.eng, m.graph, id => this.buffers.get(id));
          break;
        case 'play':
          this.pos = Math.max(0, Math.round(m.pos)); this.stopAt = m.stopAt ?? -1; this.playing = true;
          this.port.postMessage({ type: 'started', pos: this.pos, frame: currentFrame });
          break;
        case 'stop': this.playing = false; this.post(true); break;
        case 'seek': this.pos = Math.max(0, Math.round(m.pos)); this.post(true); break;
        case 'loop': this.loop = m.loop; break;
      }
    } catch (e) {
      this.port.postMessage({ type: 'error', message: String((e as Error)?.message ?? e) });
    }
  }
  private post(force = false) {
    if (!this.eng) return;
    if (!force && (this.tick++ % 6) !== 0) return; // ~16 ms at 48 kHz
    this.port.postMessage({ type: 'pos', pos: this.pos, frame: currentFrame, playing: this.playing, meters: this.eng.meters() });
  }
  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    if (!this.eng || !this.playing) { this.post(); return true; }
    const n = out[0].length;
    if (this.L.length !== n) { this.L = new Float32Array(n); this.R = new Float32Array(n); }
    this.eng.renderInto(this.pos, this.L, this.R);
    out[0].set(this.L);
    if (out[1]) out[1].set(this.R);
    this.pos += n;
    if (this.loop && this.pos >= this.loop.end) this.pos = this.loop.start;
    if (this.stopAt >= 0 && this.pos >= this.stopAt) { this.playing = false; this.post(true); this.port.postMessage({ type: 'ended', pos: this.pos }); return true; }
    this.post();
    return true;
  }
}

class RecorderProcessor extends AudioWorkletProcessor {
  private recording = false;
  private chunk: Float32Array[] = [];
  private fill = 0;
  private chunkFrame = 0;
  private channels = 1;
  private peak = 0;
  private tick = 0;
  private clipped = 0;
  private readonly size = 4096;
  constructor() {
    super();
    this.port.onmessage = (ev: MessageEvent) => {
      const m = ev.data;
      if (m.type === 'start') { this.channels = Math.max(1, Math.min(2, m.channels ?? 1)); this.reset(); this.recording = true; this.clipped = 0; this.port.postMessage({ type: 'recStarted', frame: currentFrame }); }
      if (m.type === 'stop') { this.flush(); this.recording = false; this.port.postMessage({ type: 'recStopped', frame: currentFrame, clipped: this.clipped }); }
    };
  }
  private reset() { this.chunk = Array.from({ length: this.channels }, () => new Float32Array(this.size)); this.fill = 0; }
  private flush() {
    if (!this.fill) return;
    const data = this.chunk.map(c => c.slice(0, this.fill));
    this.port.postMessage({ type: 'chunk', frame: this.chunkFrame, data }, data.map(d => d.buffer));
    this.reset();
  }
  process(inputs: Float32Array[][]): boolean {
    const inp = inputs[0];
    if (!inp || !inp.length) return true;
    const n = inp[0].length;
    for (let i = 0; i < n; i++) { const a = Math.abs(inp[0][i]); if (a > this.peak) this.peak = a; if (a >= 0.999) this.clipped++; }
    if ((this.tick++ % 8) === 0) { this.port.postMessage({ type: 'meter', peak: this.peak, clipped: this.clipped }); this.peak = 0; }
    if (!this.recording) return true;
    let i = 0;
    while (i < n) {
      if (this.fill === 0) this.chunkFrame = currentFrame + i;
      const m = Math.min(n - i, this.size - this.fill);
      for (let c = 0; c < this.channels; c++) this.chunk[c].set((inp[c] ?? inp[0]).subarray(i, i + m), this.fill);
      this.fill += m; i += m;
      if (this.fill === this.size) this.flush();
    }
    return true;
  }
}

registerProcessor('ib-engine', EngineProcessor);
registerProcessor('ib-recorder', RecorderProcessor);
