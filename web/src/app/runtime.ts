// Browser audio runtime: AudioContext + worklets (shared wasm engine),
// transport clock, video slaving, microphone recording with crash journal,
// beeps/countdown and loopback latency calibration.
import { IbWasm } from '../engine/wasm';
import type { Graph } from '../engine/graph';

export interface TransportState { playing: boolean; pos: number; recording: boolean; meters: Float32Array | null; inputPeak: number; inputClipped: number }
export interface DriftStats { samples: number; meanMs: number; maxMs: number; hardSeeks: number }

type PosListener = (t: TransportState) => void;

export class Runtime {
  ctx: AudioContext | null = null;
  node: AudioWorkletNode | null = null;
  recNode: AudioWorkletNode | null = null;
  mic: MediaStream | null = null;
  micSource: MediaStreamAudioSourceNode | null = null;
  micLabel = '';
  wasm: IbWasm | null = null;
  module: WebAssembly.Module | null = null;
  readonly rate: number;
  pcm = new Map<string, Float32Array[]>();
  private inWorklet = new Set<string>();
  private listeners = new Set<PosListener>();
  private last = { pos: 0, frame: 0, playing: false };
  state: TransportState = { playing: false, pos: 0, recording: false, meters: null, inputPeak: 0, inputClipped: 0 };
  video: HTMLVideoElement | null = null;
  videoOffset = 0;
  drift: DriftStats = { samples: 0, meanMs: 0, maxMs: 0, hardSeeks: 0 };
  private driftSum = 0;
  private started: { pos: number; frame: number } | null = null;
  private startedWaiters: ((s: { pos: number; frame: number }) => void)[] = [];
  private recChunks: { frame: number; data: Float32Array[] }[] = [];
  private recWaiters: ((m: any) => void)[] = [];
  onChunk?: (seq: number, data: Float32Array[]) => void;
  onError?: (msg: string) => void;
  onEnded?: () => void;
  private seq = 0;
  private raf = 0;
  outputLatencySec = 0;

  constructor(rate = 48000) { this.rate = rate; }

  async loadWasm(url = 'ib_engine.wasm') {
    const bytes = await (await fetch(url)).arrayBuffer();
    this.module = await WebAssembly.compile(bytes);
    this.wasm = await IbWasm.fromBytes(this.module);
    if (!this.raf && typeof requestAnimationFrame !== 'undefined') this.loop();
  }

  /** Create/resume the AudioContext. Must be called from a user gesture the first time. */
  async ensureContext(): Promise<AudioContext> {
    if (!this.ctx) {
      const ctx = new AudioContext({ sampleRate: this.rate, latencyHint: 'interactive' });
      await ctx.audioWorklet.addModule('worklet.js');
      const node = new AudioWorkletNode(ctx, 'ib-engine', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      node.port.onmessage = ev => this.onEngineMessage(ev.data);
      node.connect(ctx.destination);
      this.ctx = ctx; this.node = node;
      const ready = new Promise<void>((res, rej) => {
        const h = (ev: MessageEvent) => { if (ev.data.type === 'ready') { node.port.removeEventListener('message', h); res(); } if (ev.data.type === 'error') rej(new Error(ev.data.message)); };
        node.port.addEventListener('message', h);
      });
      node.port.postMessage({ type: 'init', module: this.module });
      await ready;
      for (const [id, chs] of this.pcm) this.pushPcm(id, chs);
      if (this.pendingGraph) this.node.port.postMessage({ type: 'graph', graph: this.pendingGraph });
    }
    if (this.ctx.state !== 'running') await this.ctx.resume();
    this.outputLatencySec = (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0);
    return this.ctx;
  }

  get contextRate() { return this.ctx?.sampleRate ?? this.rate; }

  private onEngineMessage(m: any) {
    if (m.type === 'pos') {
      this.last = { pos: m.pos, frame: m.frame, playing: m.playing };
      this.state = { ...this.state, playing: m.playing, meters: m.meters };
    } else if (m.type === 'started') {
      this.started = { pos: m.pos, frame: m.frame };
      this.startedWaiters.splice(0).forEach(f => f(this.started!));
    } else if (m.type === 'ended') {
      this.onEnded?.();
    } else if (m.type === 'error') this.onError?.(m.message);
  }

  /** Current transport position estimate (render position). */
  get position(): number {
    if (!this.ctx || !this.last.playing) return this.last.pos;
    const nowFrame = this.ctx.currentTime * this.ctx.sampleRate;
    return Math.max(0, this.last.pos + (nowFrame - this.last.frame));
  }
  /** Position the listener is hearing (render position minus output latency). */
  get audiblePosition(): number {
    const p = this.position;
    return this.last.playing ? Math.max(0, p - this.outputLatencySec * this.rate) : p;
  }

  subscribe(fn: PosListener) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    this.state = { ...this.state, pos: this.audiblePosition };
    this.syncVideo();
    for (const l of this.listeners) l(this.state);
  };

  // ---- PCM / graph -------------------------------------------------------
  setPcm(mediaId: string, chs: Float32Array[]) { this.pcm.set(mediaId, chs); if (this.node) this.pushPcm(mediaId, chs); }
  private pushPcm(mediaId: string, chs: Float32Array[]) {
    this.node!.port.postMessage({ type: 'load', mediaId, channels: chs.map(c => c.slice()) });
    this.inWorklet.add(mediaId);
  }
  dropPcm(mediaId: string) { this.pcm.delete(mediaId); this.node?.port.postMessage({ type: 'unload', mediaId }); this.inWorklet.delete(mediaId); }
  get pcmBytes() { let b = 0; for (const c of this.pcm.values()) b += c.length * (c[0]?.length ?? 0) * 4; return b; }
  private pendingGraph: Graph | null = null;
  setGraph(g: Graph) { this.pendingGraph = g; this.node?.port.postMessage({ type: 'graph', graph: g }); }

  // ---- transport ---------------------------------------------------------
  async play(pos: number, stopAt?: number) {
    await this.ensureContext();
    this.drift = { samples: 0, meanMs: 0, maxMs: 0, hardSeeks: 0 }; this.driftSum = 0;
    this.last = { pos, frame: this.ctx!.currentTime * this.ctx!.sampleRate, playing: true };
    this.node!.port.postMessage({ type: 'play', pos, stopAt });
  }
  stop() { this.node?.port.postMessage({ type: 'stop' }); this.last = { ...this.last, pos: this.position, playing: false }; this.video?.pause(); this.alt?.pause(); }
  seek(pos: number) { this.last = { ...this.last, pos: Math.max(0, Math.round(pos)) }; this.node?.port.postMessage({ type: 'seek', pos: this.last.pos }); if (!this.last.playing) this.seekVideo(); }
  setLoop(loop: { start: number; end: number } | null) { this.node?.port.postMessage({ type: 'loop', loop }); }
  get playing() { return this.last.playing; }

  // ---- video slaving -----------------------------------------------------
  /** `audible`: long films play their own sound from the video element (it is not in the engine). */
  attachVideo(v: HTMLVideoElement | null, offset = 0, audible = false, volume = 1) {
    this.video = v; this.videoOffset = offset;
    if (v) { v.muted = !audible; v.volume = Math.max(0, Math.min(1, volume)); this.seekVideo(); }
  }
  /** Extra audio element slaved like the video (e.g. the background without voices of a long film). */
  alt: HTMLAudioElement | null = null;
  attachAltAudio(a: HTMLAudioElement | null, volume = 1) { this.alt = a; if (a) { a.volume = Math.max(0, Math.min(1, volume)); this.seekVideo(); } }
  private seekVideo() {
    const t = (this.last.pos - this.videoOffset) / this.rate;
    for (const v of [this.video, this.alt]) if (v && Number.isFinite(v.duration)) v.currentTime = Math.max(0, Math.min(v.duration, t));
  }
  private syncVideo() {
    this.syncElement(this.alt, false);
    this.syncElement(this.video, true);
  }
  private syncElement(v: HTMLMediaElement | null, stats: boolean) {
    if (!v || !Number.isFinite(v.duration) || v.readyState < 2) return;
    if (!this.last.playing) { if (!v.paused) v.pause(); return; }
    const target = (this.audiblePosition - this.videoOffset) / this.rate;
    if (target < 0 || target > v.duration) { if (!v.paused) v.pause(); return; }
    if (v.paused) { v.currentTime = target; v.play().catch(() => {}); return; }
    const diff = v.currentTime - target;
    const ad = Math.abs(diff);
    if (ad > 0.08) { v.currentTime = target; if (stats) this.drift.hardSeeks++; v.playbackRate = 1; return; }
    v.playbackRate = Math.max(0.95, Math.min(1.05, 1 - diff * 0.8));
    if (!stats) return;
    this.drift.samples++; this.driftSum += ad * 1000;
    this.drift.meanMs = this.driftSum / this.drift.samples;
    if (this.drift.samples > 30) this.drift.maxMs = Math.max(this.drift.maxMs, ad * 1000);
  }

  // ---- microphone / recording ------------------------------------------
  async listInputs(): Promise<MediaDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    return (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput');
  }
  async openMic(deviceId?: string): Promise<{ label: string; simulated: boolean; channels: number }> {
    const ctx = await this.ensureContext();
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('getUserMedia unavailable (needs https or localhost)');
    if (this.mic) this.closeMic();
    this.mic = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 1 } } });
    const track = this.mic.getAudioTracks()[0];
    this.micLabel = track?.label ?? 'microphone';
    this.micSource = ctx.createMediaStreamSource(this.mic);
    this.recNode = new AudioWorkletNode(ctx, 'ib-recorder', { numberOfInputs: 1, numberOfOutputs: 0 });
    this.recNode.port.onmessage = ev => this.onRecMessage(ev.data);
    this.micSource.connect(this.recNode);
    const settings = track?.getSettings?.() ?? {};
    return { label: this.micLabel, simulated: /fake|simulat/i.test(this.micLabel), channels: (settings as any).channelCount ?? 1 };
  }
  closeMic() { this.mic?.getTracks().forEach(t => t.stop()); this.micSource?.disconnect(); this.recNode?.disconnect(); this.mic = null; this.micSource = null; this.recNode = null; }
  private onRecMessage(m: any) {
    if (m.type === 'meter') this.state = { ...this.state, inputPeak: m.peak, inputClipped: m.clipped };
    else if (m.type === 'chunk') { this.recChunks.push({ frame: m.frame, data: m.data }); this.onChunk?.(this.seq++, m.data); }
    else if (m.type === 'recStarted' || m.type === 'recStopped') this.recWaiters.splice(0).forEach(f => f(m));
  }
  private waitRec(): Promise<any> { return new Promise(res => this.recWaiters.push(res)); }
  private waitStarted(): Promise<{ pos: number; frame: number }> { return new Promise(res => this.startedWaiters.push(res)); }

  /** Start capture and playback from `fromPos`. Beeps at cueStart-3s/-2s/-1s. */
  async startRecording(fromPos: number, opts: { beepsAt?: number; stopAt?: number }): Promise<void> {
    if (!this.recNode) throw new Error('Microphone not open');
    this.recChunks = []; this.seq = 0;
    const startedP = this.waitStarted();
    const recP = this.waitRec();
    this.recNode.port.postMessage({ type: 'start', channels: 1 });
    await recP;
    await this.play(fromPos, opts.stopAt);
    const st = await startedP;
    this.state = { ...this.state, recording: true };
    if (opts.beepsAt !== undefined) this.scheduleBeeps(st, opts.beepsAt);
  }
  private scheduleBeeps(st: { pos: number; frame: number }, cueStart: number) {
    const ctx = this.ctx!; const sr = ctx.sampleRate;
    for (const k of [3, 2, 1]) {
      const t = st.frame / sr + (cueStart - k * this.rate - st.pos) / this.rate;
      if (t <= ctx.currentTime + 0.01) continue;
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = 1000; g.gain.value = 0.25;
      o.connect(g).connect(ctx.destination);
      o.start(t); o.stop(t + 0.1);
    }
  }
  /** Stop and return captured PCM plus timeline position of its first sample. */
  async stopRecording(): Promise<{ channels: Float32Array[]; recordStart: number; clipped: number }> {
    if (!this.recNode) throw new Error('Microphone not open');
    const stopP = this.waitRec();
    this.recNode.port.postMessage({ type: 'stop' });
    const stopped = await stopP;
    this.stop();
    this.state = { ...this.state, recording: false };
    const chunks = this.recChunks; this.recChunks = [];
    const total = chunks.reduce((a, c) => a + c.data[0].length, 0);
    const nch = chunks[0]?.data.length ?? 1;
    const out = Array.from({ length: nch }, () => new Float32Array(total));
    let o = 0; for (const c of chunks) { c.data.forEach((d, ch) => out[ch].set(d, o)); o += c.data[0].length; }
    const st = this.started ?? { pos: 0, frame: 0 };
    const firstFrame = chunks[0]?.frame ?? st.frame;
    const ratio = this.rate / this.contextRate;
    const recordStart = Math.round(st.pos + (firstFrame - st.frame) * ratio);
    return { channels: out, recordStart, clipped: stopped.clipped ?? 0 };
  }

  /**
   * Loopback calibration: plays clicks and measures their arrival in the input
   * (round-trip latency). Needs speakers+mic in a quiet room or a loopback cable.
   */
  async calibrateLatency(): Promise<{ latencyMs: number | null; confidence: number; detail: string }> {
    const ctx = await this.ensureContext();
    if (!this.recNode) throw new Error('Open the microphone first');
    const sr = ctx.sampleRate;
    const click = ctx.createBuffer(1, 64, sr); const cd = click.getChannelData(0);
    for (let i = 0; i < 64; i++) cd[i] = Math.sin((i / 64) * Math.PI) * (i % 2 ? 0.8 : -0.8);
    this.recChunks = [];
    const recP = this.waitRec(); this.recNode.port.postMessage({ type: 'start', channels: 1 }); const rs = await recP;
    const t0 = ctx.currentTime + 0.3; const times: number[] = [];
    for (let k = 0; k < 6; k++) { const s = ctx.createBufferSource(); s.buffer = click; s.connect(ctx.destination); const t = t0 + k * 0.4; s.start(t); times.push(Math.round(t * sr)); }
    await new Promise(r => setTimeout(r, (0.3 + 6 * 0.4 + 0.5) * 1000));
    const stopP = this.waitRec(); this.recNode.port.postMessage({ type: 'stop' }); await stopP;
    const chunks = this.recChunks; this.recChunks = [];
    const total = chunks.reduce((a, c) => a + c.data[0].length, 0);
    const x = new Float32Array(total); let o = 0; for (const c of chunks) { x.set(c.data[0], o); o += c.data[0].length; }
    const base = chunks[0]?.frame ?? rs.frame;
    const lats: number[] = []; let ratios = 0;
    for (const tf of times) {
      const a = tf - base, b = Math.min(x.length, a + Math.round(0.35 * sr));
      if (a < 0 || a >= x.length) continue;
      let best = -1, bv = 0, sum = 0, cnt = 0;
      for (let i = a; i < b; i++) { const v = Math.abs(x[i]); sum += v; cnt++; if (v > bv) { bv = v; best = i; } }
      const mean = sum / Math.max(1, cnt);
      if (best >= 0 && bv > 8 * mean && bv > 0.01) { lats.push(best - tf + base); ratios += bv / (mean + 1e-9); }
    }
    if (lats.length < 3) return { latencyMs: null, confidence: 0, detail: `Clicks not detected (${lats.length}/6). Use speakers+mic or a loopback cable; headphones block calibration.` };
    lats.sort((p, q) => p - q);
    const med = lats[Math.floor(lats.length / 2)];
    const spread = (lats[lats.length - 1] - lats[0]) / sr * 1000;
    const conf = Math.max(0, Math.min(1, lats.length / 6 - spread / 20));
    return { latencyMs: (med / sr) * 1000, confidence: conf, detail: `${lats.length}/6 clicks, spread ${spread.toFixed(1)} ms` };
  }

  dispose() { cancelAnimationFrame(this.raf); this.closeMic(); this.ctx?.close(); this.ctx = null; this.node = null; }
}
