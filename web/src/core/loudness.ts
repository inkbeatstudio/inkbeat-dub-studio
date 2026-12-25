// Streaming loudness (ITU-R BS.1770-4 / EBU R128) and a look-ahead peak limiter, block by block, so a
// whole film can be measured and normalised without holding it in memory.

/** K-weighting biquad coefficients for any sample rate (BS.1770 pre-filter + RLB high-pass). */
function kCoeffs(fs: number) {
  // shelving pre-filter
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  let K = Math.tan(Math.PI * f0 / fs), Vh = 10 ** (G / 20), Vb = Vh ** 0.4996667741545416;
  let a0 = 1 + K / Q + K * K;
  const s = { b0: (Vh + Vb * K / Q + K * K) / a0, b1: 2 * (K * K - Vh) / a0, b2: (Vh - Vb * K / Q + K * K) / a0, a1: 2 * (K * K - 1) / a0, a2: (1 - K / Q + K * K) / a0 };
  // RLB high-pass
  f0 = 38.13547087602444; Q = 0.5003270373238773; K = Math.tan(Math.PI * f0 / fs);
  a0 = 1 + K / Q + K * K;
  const h = { b0: 1, b1: -2, b2: 1, a1: 2 * (K * K - 1) / a0, a2: (1 - K / Q + K * K) / a0 };
  return { s, h };
}

class Biquad {
  private z1 = 0; private z2 = 0;
  constructor(private c: { b0: number; b1: number; b2: number; a1: number; a2: number }) {}
  run(x: number) { const y = this.c.b0 * x + this.z1; this.z1 = this.c.b1 * x - this.c.a1 * y + this.z2; this.z2 = this.c.b2 * x - this.c.a2 * y; return y; }
}

/** 4x oversampled true-peak estimate (windowed-sinc interpolation, 48 taps per phase). */
class TruePeak {
  private hist: Float32Array; private pos = 0; peak = 0;
  private static taps = (() => {
    const N = 12, P = 4, t: Float32Array[] = [];
    for (let p = 1; p < P; p++) {
      const row = new Float32Array(2 * N);
      for (let k = 0; k < 2 * N; k++) {
        const x = k - N + 1 - p / P, sinc = Math.sin(Math.PI * x) / (Math.PI * x);
        const w = 0.5 + 0.5 * Math.cos(Math.PI * x / N);
        row[k] = sinc * w;
      }
      t.push(row);
    }
    return t;
  })();
  constructor() { this.hist = new Float32Array(24); }
  private quiet = 0;
  push(x: number) {
    this.hist[this.pos] = x; this.pos = (this.pos + 1) % 24;
    const a = Math.abs(x); if (a > this.peak) this.peak = a;
    // Inter-sample peaks of band-limited audio stay well under 2x the neighbouring samples: skip the
    // interpolation while the last samples are far below the current peak (keeps a film fast to measure).
    if (a * 2 < this.peak) { if (++this.quiet > 24) return; } else this.quiet = 0;
    for (const row of TruePeak.taps) {
      let y = 0;
      for (let k = 0; k < 24; k++) y += row[k] * this.hist[(this.pos + k) % 24];
      const ay = Math.abs(y); if (ay > this.peak) this.peak = ay;
    }
  }
}

export class LoudnessMeter {
  private fl: [Biquad, Biquad][]; private tp: TruePeak[];
  private blockLen: number; private step: number;
  private acc: number[] = []; private sub: number[] = []; private subSum = 0; private subN = 0;
  private blocks: number[] = [];
  private subLen: number;
  constructor(private fs: number, channels = 2, private withTruePeak = true) {
    const { s, h } = kCoeffs(fs);
    this.fl = Array.from({ length: channels }, () => [new Biquad(s), new Biquad(h)] as [Biquad, Biquad]);
    this.tp = Array.from({ length: channels }, () => new TruePeak());
    this.blockLen = Math.round(0.4 * fs); this.step = Math.round(0.1 * fs); this.subLen = this.step;
    void this.blockLen; void this.acc;
  }
  /** Feed planar channels (same length). */
  push(ch: Float32Array[]) {
    const n = ch[0].length;
    for (let i = 0; i < n; i++) {
      let e = 0;
      for (let c = 0; c < ch.length; c++) {
        const x = ch[c][i];
        const y = this.fl[c][1].run(this.fl[c][0].run(x));
        e += y * y;
        if (this.withTruePeak) this.tp[c].push(x);
      }
      this.subSum += e; this.subN++;
      if (this.subN === this.subLen) {
        this.sub.push(this.subSum / this.subLen); this.subSum = 0; this.subN = 0;
        if (this.sub.length >= 4) { const m = (this.sub[this.sub.length - 1] + this.sub[this.sub.length - 2] + this.sub[this.sub.length - 3] + this.sub[this.sub.length - 4]) / 4; this.blocks.push(m); if (this.sub.length > 8) this.sub.splice(0, this.sub.length - 4); }
      }
    }
  }
  /** Integrated loudness (LUFS) with absolute (-70) and relative (-10 LU) gating. */
  integrated(): number {
    const L = (z: number) => -0.691 + 10 * Math.log10(z);
    const abs = this.blocks.filter(z => L(z) > -70);
    if (!abs.length) return -Infinity;
    const rel = L(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
    const g = abs.filter(z => L(z) > rel);
    return g.length ? L(g.reduce((a, b) => a + b, 0) / g.length) : -Infinity;
  }
  truePeakDb(): number { return 20 * Math.log10(Math.max(1e-9, ...this.tp.map(t => t.peak))); }
}

/** Gain (dB) that brings `measured` to `target`, then the ceiling the limiter must hold. */
export function normalisationPlan(measuredLufs: number, measuredTpDb: number, targetLufs: number, maxTpDb: number) {
  if (!Number.isFinite(measuredLufs)) return { gainDb: 0, limit: false, ceilingDb: maxTpDb };
  const gainDb = Math.max(-30, Math.min(30, targetLufs - measuredLufs));
  return { gainDb, limit: measuredTpDb + gainDb > maxTpDb - 0.3, ceilingDb: maxTpDb - 0.5 };
}

/** Streaming look-ahead limiter (stereo-linked): applies `gainDb`, keeps samples under the ceiling. */
export class LookaheadLimiter {
  private la: number; private bufL: Float32Array; private bufR: Float32Array; private w = 0; private filled = 0;
  private env = 1; private readonly rel: number; private readonly g: number; private readonly ceil: number;
  private peaks: Float32Array;
  constructor(fs: number, gainDb: number, ceilingDb: number, lookaheadMs = 5, releaseMs = 120) {
    this.la = Math.max(1, Math.round(fs * lookaheadMs / 1000));
    this.bufL = new Float32Array(this.la); this.bufR = new Float32Array(this.la); this.peaks = new Float32Array(this.la);
    this.rel = Math.exp(-1 / (fs * releaseMs / 1000)); this.g = 10 ** (gainDb / 20); this.ceil = 10 ** (ceilingDb / 20);
  }
  /** Process in place; output is delayed by the look-ahead (call flush at the end). */
  process(L: Float32Array, R: Float32Array) {
    for (let i = 0; i < L.length; i++) {
      const l = L[i] * this.g, r = R[i] * this.g;
      const pk = Math.max(Math.abs(l), Math.abs(r));
      this.peaks[this.w] = pk;
      let mx = 0; for (let k = 0; k < this.la; k++) if (this.peaks[k] > mx) mx = this.peaks[k];
      const need = mx > this.ceil ? this.ceil / mx : 1;
      this.env = need < this.env ? need : need + (this.env - need) * this.rel;
      const ol = this.bufL[this.w], or = this.bufR[this.w];
      this.bufL[this.w] = l; this.bufR[this.w] = r; this.w = (this.w + 1) % this.la;
      if (this.filled < this.la) { this.filled++; L[i] = 0; R[i] = 0; continue; }
      L[i] = Math.max(-this.ceil, Math.min(this.ceil, ol * this.env)); R[i] = Math.max(-this.ceil, Math.min(this.ceil, or * this.env));
    }
  }
  latency() { return this.la; }
}

/** Normalise whole channels in place (mix exports that are already in memory). Returns the report. */
export function normaliseInPlace(ch: [Float32Array, Float32Array], fs: number, targetLufs: number, maxTpDb: number) {
  const m0 = new LoudnessMeter(fs, 2); m0.push(ch);
  const before = m0.integrated(), tp0 = m0.truePeakDb();
  const plan = normalisationPlan(before, tp0, targetLufs, maxTpDb);
  if (!Number.isFinite(before)) return { before, after: before, truePeakDb: tp0, gainDb: 0, limited: false };
  const lim = new LookaheadLimiter(fs, plan.gainDb, plan.ceilingDb);
  const n = ch[0].length, la = lim.latency();
  const L = new Float32Array(n + la), R = new Float32Array(n + la);
  L.set(ch[0]); R.set(ch[1]);
  lim.process(L, R);
  ch[0].set(L.subarray(la, la + n)); ch[1].set(R.subarray(la, la + n));
  const m1 = new LoudnessMeter(fs, 2); m1.push(ch);
  return { before, after: m1.integrated(), truePeakDb: m1.truePeakDb(), gainDb: plan.gainDb, limited: plan.limit };
}

/** Streaming version: wraps a block source, removes the limiter delay so output stays aligned. */
export class StreamNormaliser {
  private lim: LookaheadLimiter; private skip: number; private meter: LoudnessMeter;
  constructor(fs: number, gainDb: number, ceilingDb: number) { this.lim = new LookaheadLimiter(fs, gainDb, ceilingDb); this.skip = this.lim.latency(); this.meter = new LoudnessMeter(fs, 2); }
  /** Returns the processed (aligned) part of this block; call with final=true and zeros to drain. */
  process(l: Float32Array, r: Float32Array): [Float32Array, Float32Array] {
    const L = l.slice(), R = r.slice();
    this.lim.process(L, R);
    let a = 0; if (this.skip > 0) { a = Math.min(this.skip, L.length); this.skip -= a; }
    const out: [Float32Array, Float32Array] = [L.subarray(a), R.subarray(a)];
    this.meter.push(out);
    return out;
  }
  /** Drain the look-ahead (feed silence of the limiter's latency). */
  drain(): [Float32Array, Float32Array] { const z = new Float32Array(this.lim.latency()); return this.process(z, z.slice()); }
  report() { return { after: this.meter.integrated(), truePeakDb: this.meter.truePeakDb() }; }
}
