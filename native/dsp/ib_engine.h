// INKBEAT DUB STUDIO — FX chain and timeline mixer engine.
// Positions are integer samples (carried as double across the C ABI so they
// are exact up to 2^53). The same engine renders realtime blocks (AudioWorklet)
// and offline exports, so preview == export for the processing chain.
#pragma once
#include "ib_analysis.h"

namespace ib {

// Flat float parameter block shared with JS (Float32Array view). Index map is
// part of the ABI: keep web/src/engine/fxparams.ts in sync (checked by tests).
enum FxParam {
  P_HP_ON = 0, P_HP_FREQ,
  P_LP_ON, P_LP_FREQ,
  P_EQ1_ON, P_EQ1_TYPE, P_EQ1_FREQ, P_EQ1_GAIN, P_EQ1_Q,
  P_EQ2_ON, P_EQ2_TYPE, P_EQ2_FREQ, P_EQ2_GAIN, P_EQ2_Q,
  P_EQ3_ON, P_EQ3_TYPE, P_EQ3_FREQ, P_EQ3_GAIN, P_EQ3_Q,
  P_EQ4_ON, P_EQ4_TYPE, P_EQ4_FREQ, P_EQ4_GAIN, P_EQ4_Q,
  P_GATE_ON, P_GATE_THR, P_GATE_RANGE, P_GATE_ATT, P_GATE_HOLD, P_GATE_REL,
  P_DS_ON, P_DS_FREQ, P_DS_THR, P_DS_RATIO,
  P_COMP_ON, P_COMP_THR, P_COMP_RATIO, P_COMP_ATT, P_COMP_REL, P_COMP_KNEE, P_COMP_MAKEUP,
  P_SAT_ON, P_SAT_DRIVE, P_SAT_MIX,
  P_DLY_ON, P_DLY_TIME, P_DLY_FB, P_DLY_MIX,
  P_REV_ON, P_REV_SIZE, P_REV_DAMP, P_REV_MIX, P_REV_PRE,
  P_LIM_ON, P_LIM_CEIL, P_LIM_REL,
  P_OUT_GAIN,
  P_BYPASS,
  P_DC_ON,
  P_COUNT
};

inline void fxDefaults(float* p) {
  for (int i = 0; i < P_COUNT; ++i) p[i] = 0;
  p[P_HP_FREQ] = 80; p[P_LP_FREQ] = 16000;
  const float f[4] = {120, 400, 3000, 8000}; const int t[4] = {kLowShelf, kPeak, kPeak, kHighShelf};
  for (int b = 0; b < 4; ++b) { const int o = P_EQ1_ON + b * 5; p[o + 1] = (float)t[b]; p[o + 2] = f[b]; p[o + 3] = 0; p[o + 4] = 0.9f; }
  p[P_GATE_THR] = -55; p[P_GATE_RANGE] = -30; p[P_GATE_ATT] = 1; p[P_GATE_HOLD] = 40; p[P_GATE_REL] = 120;
  p[P_DS_FREQ] = 6500; p[P_DS_THR] = -30; p[P_DS_RATIO] = 4;
  p[P_COMP_THR] = -18; p[P_COMP_RATIO] = 3; p[P_COMP_ATT] = 8; p[P_COMP_REL] = 120; p[P_COMP_KNEE] = 6; p[P_COMP_MAKEUP] = 0;
  p[P_SAT_DRIVE] = 6; p[P_SAT_MIX] = 0.5f;
  p[P_DLY_TIME] = 250; p[P_DLY_FB] = 0.3f; p[P_DLY_MIX] = 0.2f;
  p[P_REV_SIZE] = 0.5f; p[P_REV_DAMP] = 0.4f; p[P_REV_MIX] = 0.18f; p[P_REV_PRE] = 12;
  p[P_LIM_CEIL] = -1; p[P_LIM_REL] = 80;
  p[P_OUT_GAIN] = 0;
}

struct FxChain {
  double fs = 48000;
  float params[P_COUNT];
  DcBlocker dc;
  Biquad hp, lp, eq[4];
  Gate gate; DeEsser ds; Compressor comp; Saturation sat; Delay dly; Reverb rev; Limiter lim;
  void init(double sr) {
    fs = sr; fxDefaults(params);
    dc.init(sr); gate.init(sr); ds.init(sr); comp.init(sr); dly.init(sr); rev.init(sr); lim.init(sr);
    commit();
  }
  void destroy() { dly.destroy(); rev.destroy(); lim.destroy(); }
  // Clamp parameters into safe ranges and recompute coefficients.
  void commit() {
    float* p = params;
    for (int i = 0; i < P_COUNT; ++i) if (!(p[i] == p[i])) p[i] = 0;
    p[P_HP_FREQ] = clampf(p[P_HP_FREQ], 20, 1000);
    p[P_LP_FREQ] = clampf(p[P_LP_FREQ], 1000, (float)(fs * 0.45));
    hp.c = designBiquad(kHighPass, fs, p[P_HP_FREQ], 0, 0.707);
    lp.c = designBiquad(kLowPass, fs, p[P_LP_FREQ], 0, 0.707);
    for (int b = 0; b < 4; ++b) {
      const int o = P_EQ1_ON + b * 5;
      p[o + 1] = (float)clampi((int)p[o + 1], 0, 6);
      p[o + 2] = clampf(p[o + 2], 20, (float)(fs * 0.45));
      p[o + 3] = clampf(p[o + 3], -24, 24);
      p[o + 4] = clampf(p[o + 4], 0.1f, 18);
      eq[b].c = designBiquad((int)p[o + 1], fs, p[o + 2], p[o + 3], p[o + 4]);
    }
    gate.threshold = (p[P_GATE_THR] = clampf(p[P_GATE_THR], -90, 0)); gate.rangeDb = (p[P_GATE_RANGE] = clampf(p[P_GATE_RANGE], -80, 0));
    gate.setTimes((p[P_GATE_ATT] = clampf(p[P_GATE_ATT], 0.1f, 50)), (p[P_GATE_REL] = clampf(p[P_GATE_REL], 5, 2000)), (p[P_GATE_HOLD] = clampf(p[P_GATE_HOLD], 0, 500)));
    ds.freq = (p[P_DS_FREQ] = clampf(p[P_DS_FREQ], 2000, (float)(fs * 0.45))); ds.threshold = (p[P_DS_THR] = clampf(p[P_DS_THR], -60, 0)); ds.ratio = (p[P_DS_RATIO] = clampf(p[P_DS_RATIO], 1, 20)); ds.update();
    comp.threshold = (p[P_COMP_THR] = clampf(p[P_COMP_THR], -60, 0)); comp.ratio = (p[P_COMP_RATIO] = clampf(p[P_COMP_RATIO], 1, 30));
    comp.knee = (p[P_COMP_KNEE] = clampf(p[P_COMP_KNEE], 0, 24)); comp.makeup = (p[P_COMP_MAKEUP] = clampf(p[P_COMP_MAKEUP], -12, 24));
    comp.setTimes((p[P_COMP_ATT] = clampf(p[P_COMP_ATT], 0.1f, 200)), (p[P_COMP_REL] = clampf(p[P_COMP_REL], 5, 3000)));
    sat.drive = (p[P_SAT_DRIVE] = clampf(p[P_SAT_DRIVE], 0, 36)); sat.mix = (p[P_SAT_MIX] = clampf(p[P_SAT_MIX], 0, 1));
    dly.timeMs = (p[P_DLY_TIME] = clampf(p[P_DLY_TIME], 1, 1990)); dly.feedback = (p[P_DLY_FB] = clampf(p[P_DLY_FB], 0, 0.95f)); dly.mix = (p[P_DLY_MIX] = clampf(p[P_DLY_MIX], 0, 1));
    rev.size = (p[P_REV_SIZE] = clampf(p[P_REV_SIZE], 0, 1)); rev.damp = (p[P_REV_DAMP] = clampf(p[P_REV_DAMP], 0, 1)); rev.mix = (p[P_REV_MIX] = clampf(p[P_REV_MIX], 0, 1)); rev.predelayMs = (p[P_REV_PRE] = clampf(p[P_REV_PRE], 0, 240));
    if (on(P_DLY_ON)) dly.ensure();   // allocate outside the audio callback
    if (on(P_REV_ON)) rev.ensure();
    lim.ceilingDb = (p[P_LIM_CEIL] = clampf(p[P_LIM_CEIL], -24, 0)); lim.releaseMs = (p[P_LIM_REL] = clampf(p[P_LIM_REL], 5, 2000));
    p[P_OUT_GAIN] = clampf(p[P_OUT_GAIN], -60, 24);
  }
  void reset() {
    dc.reset(); hp.reset(); lp.reset(); for (auto& e : eq) e.reset();
    gate.reset(); ds.reset(); comp.reset(); dly.reset(); rev.reset(); lim.reset();
  }
  bool on(int idx) const { return params[idx] > 0.5f; }
  void process(float* L, float* R, int n) {
    if (on(P_BYPASS)) return;
    for (int i = 0; i < n; ++i) { L[i] = sanitize(L[i]); R[i] = sanitize(R[i]); }
    if (on(P_DC_ON)) for (int i = 0; i < n; ++i) { L[i] = dc.tick(0, L[i]); R[i] = dc.tick(1, R[i]); }
    if (on(P_HP_ON)) for (int i = 0; i < n; ++i) { L[i] = hp.tick(0, L[i]); R[i] = hp.tick(1, R[i]); }
    if (on(P_LP_ON)) for (int i = 0; i < n; ++i) { L[i] = lp.tick(0, L[i]); R[i] = lp.tick(1, R[i]); }
    for (int b = 0; b < 4; ++b) if (on(P_EQ1_ON + b * 5)) for (int i = 0; i < n; ++i) { L[i] = eq[b].tick(0, L[i]); R[i] = eq[b].tick(1, R[i]); }
    if (on(P_GATE_ON)) gate.process(L, R, n);
    if (on(P_DS_ON)) ds.process(L, R, n);
    if (on(P_COMP_ON)) comp.process(L, R, n);
    if (on(P_SAT_ON)) sat.process(L, R, n);
    if (on(P_DLY_ON)) dly.process(L, R, n);
    if (on(P_REV_ON)) rev.process(L, R, n);
    const float og = dbToLin(params[P_OUT_GAIN]);
    if (og != 1.0f) for (int i = 0; i < n; ++i) { L[i] *= og; R[i] *= og; }
    if (on(P_LIM_ON)) lim.process(L, R, n);
  }
  // Static EQ response (HP/LP/EQ bands) in dB at frequency f.
  double responseDb(double f) const {
    double db = 0;
    if (on(P_HP_ON)) db += biquadMagDb(hp.c, fs, f);
    if (on(P_LP_ON)) db += biquadMagDb(lp.c, fs, f);
    for (int b = 0; b < 4; ++b) if (on(P_EQ1_ON + b * 5)) db += biquadMagDb(eq[b].c, fs, f);
    return db;
  }
};

struct Clip {
  int track, buffer;
  double start, srcOffset, length;  // samples
  float gain;                       // linear
  int fadeIn, fadeOut;              // samples
  int muted;
};

struct Buffer {
  float* L = nullptr; float* R = nullptr;  // R may equal L (mono)
  int frames = 0; bool owned = false;
};

// A breakpoint curve (sample position, value), linear between points, held before the first and after the last.
struct Lane {
  double* pos = nullptr; float* val = nullptr; int n = 0;
  void clear() { if (pos) { dealloc(pos); dealloc(val); } pos = nullptr; val = nullptr; n = 0; }
  bool set(const double* p, const float* v, int count, float lo, float hi) {
    clear();
    if (count <= 0) return true;
    for (int i = 1; i < count; ++i) if (p[i] < p[i - 1]) return false;
    pos = allocArray<double>(count); val = allocArray<float>(count);
    if (!pos || !val) { clear(); return false; }
    for (int i = 0; i < count; ++i) { pos[i] = p[i]; val[i] = clampf(v[i], lo, hi); }
    n = count; return true;
  }
  float at(double x) const {
    if (x <= pos[0]) return val[0];
    if (x >= pos[n - 1]) return val[n - 1];
    int lo = 0, hi = n - 1;
    while (hi - lo > 1) { const int m = (lo + hi) >> 1; if (pos[m] <= x) lo = m; else hi = m; }
    const double f = pos[hi] > pos[lo] ? (x - pos[lo]) / (pos[hi] - pos[lo]) : 1.0;
    return (float)(val[lo] + (val[hi] - val[lo]) * f);
  }
};

struct Track {
  float gain = 1, pan = 0;  // pan -1..1
  // Pan automation (absolute pan -1..1). Evaluated at the end of each block; the per-block gain ramp smooths it.
  Lane panLane;
  int mute = 0, solo = 0, phase = 0, active = 0, fresh = 1;
  float send[2] = {0, 0}, curSend[2] = {0, 0};  // post-fader aux sends (linear)  // fresh: jump gains (no ramp) on first block
  float curGainL = 1, curGainR = 1;  // smoothed
  FxChain fx;
  float peakL = 0, peakR = 0, rms = 0;
  // Volume automation: points (sample position, dB), linear in dB between points.
  double* autoPos = nullptr; float* autoDb = nullptr; int autoN = 0;
  void clearAutomation() { if (autoPos) { dealloc(autoPos); dealloc(autoDb); } autoPos = nullptr; autoDb = nullptr; autoN = 0; }
  bool setAutomation(const double* pos, const float* db, int n) {
    clearAutomation();
    if (n <= 0) return true;
    for (int i = 1; i < n; ++i) if (pos[i] < pos[i - 1]) return false;   // must be sorted
    autoPos = allocArray<double>(n); autoDb = allocArray<float>(n);
    if (!autoPos || !autoDb) { clearAutomation(); return false; }
    for (int i = 0; i < n; ++i) { autoPos[i] = pos[i]; autoDb[i] = clampf(db[i], -96, 24); }
    autoN = n; return true;
  }
  inline float automationDb(double x, int& seg) const {
    if (x <= autoPos[0]) { seg = 0; return autoDb[0]; }
    if (x >= autoPos[autoN - 1]) { seg = autoN - 1; return autoDb[autoN - 1]; }
    while (seg + 1 < autoN && autoPos[seg + 1] <= x) seg++;
    while (seg > 0 && autoPos[seg] > x) seg--;
    const double a = autoPos[seg], b = autoPos[seg + 1];
    const double f = b > a ? (x - a) / (b - a) : 1.0;
    return (float)(autoDb[seg] + (autoDb[seg + 1] - autoDb[seg]) * f);
  }
};

struct Bus {
  FxChain fx; float gain = 1; float peakL = 0, peakR = 0;
  float* l = nullptr; float* r = nullptr;
};

struct Engine {
  static constexpr int kMaxTracks = 24, kMaxBuffers = 512, kMaxClips = 4096;
  double fs = 48000; int maxBlock = 128;
  Track tracks[kMaxTracks];
  Buffer buffers[kMaxBuffers];
  Clip clips[kMaxClips]; int clipCount = 0;
  FxChain master; float masterGain = 1, mPeakL = 0, mPeakR = 0, mRms = 0;
  static constexpr int kBuses = 2;
  Bus buses[kBuses];
  float* tl = nullptr; float* tr = nullptr;
  double expectedPos = -1;
  void init(double sr, int block) {
    fs = sr; maxBlock = block < 16 ? 16 : block;
    for (auto& t : tracks) t.fx.init(sr);
    master.init(sr);
    tl = allocArray<float>(maxBlock); tr = allocArray<float>(maxBlock);
    for (auto& b : buses) { b.fx.init(sr); b.l = allocArray<float>(maxBlock); b.r = allocArray<float>(maxBlock); }
  }
  void destroy() {
    for (auto& t : tracks) { t.fx.destroy(); t.clearAutomation(); t.panLane.clear(); }
    master.destroy();
    for (auto& b : buses) { b.fx.destroy(); dealloc(b.l); dealloc(b.r); }
    for (auto& b : buffers) freeBuffer(b);
    dealloc(tl); dealloc(tr);
  }
  static void freeBuffer(Buffer& b) {
    if (b.owned) { if (b.R && b.R != b.L) dealloc(b.R); dealloc(b.L); }
    b = Buffer();
  }
  int allocBuffer(int frames, int channels) {
    for (int i = 0; i < kMaxBuffers; ++i) if (!buffers[i].L) {
      Buffer& b = buffers[i];
      b.L = allocArray<float>(frames); b.R = channels > 1 ? allocArray<float>(frames) : b.L;
      if (!b.L || !b.R) { freeBuffer(b); return -1; }
      b.frames = frames; b.owned = true; return i;
    }
    return -1;
  }
  void resetState() { for (auto& t : tracks) { t.fx.reset(); t.fresh = 1; } master.reset(); for (auto& b : buses) b.fx.reset(); }
  int addClip(const Clip& c) {
    if (clipCount >= kMaxClips || c.track < 0 || c.track >= kMaxTracks || c.buffer < 0 || c.buffer >= kMaxBuffers) return -1;
    clips[clipCount] = c; tracks[c.track].active = 1; return clipCount++;
  }
  // Render [pos, pos+n) into outL/outR. n may exceed maxBlock (chunked).
  void render(double pos, int n, float* outL, float* outR) {
    if (pos != expectedPos) resetState();
    int done = 0;
    while (done < n) {
      const int m = (n - done) < maxBlock ? (n - done) : maxBlock;
      renderBlock(pos + done, m, outL + done, outR + done);
      done += m;
    }
    expectedPos = pos + n;
  }
  void renderBlock(double pos, int n, float* outL, float* outR) {
    zero(outL, sizeof(float) * n); zero(outR, sizeof(float) * n);
    for (auto& b : buses) { zero(b.l, sizeof(float) * n); zero(b.r, sizeof(float) * n); }
    bool anySolo = false;
    for (auto& t : tracks) if (t.active && t.solo) anySolo = true;
    for (int ti = 0; ti < kMaxTracks; ++ti) {
      Track& t = tracks[ti];
      if (!t.active) continue;
      zero(tl, sizeof(float) * n); zero(tr, sizeof(float) * n);
      for (int ci = 0; ci < clipCount; ++ci) {
        const Clip& c = clips[ci];
        if (c.track != ti || c.muted) continue;
        const Buffer& b = buffers[c.buffer];
        if (!b.L) continue;
        const double cs = c.start, ce = c.start + c.length;
        if (ce <= pos || cs >= pos + n) continue;
        const int i0 = cs > pos ? (int)(cs - pos) : 0;
        const int i1 = ce < pos + n ? (int)(ce - pos) : n;
        for (int i = i0; i < i1; ++i) {
          const double rel = pos + i - cs;           // offset inside clip
          const long long src = (long long)(rel + c.srcOffset);
          if (src < 0 || src >= b.frames) continue;
          float g = c.gain;
          if (c.fadeIn > 0 && rel < c.fadeIn) g *= (float)(rel / c.fadeIn);
          const double toEnd = c.length - rel;
          if (c.fadeOut > 0 && toEnd < c.fadeOut) g *= (float)(toEnd / c.fadeOut);
          tl[i] += b.L[src] * g; tr[i] += b.R[src] * g;
        }
      }
      t.fx.process(tl, tr, n);
      if (t.autoN > 0) {
        int seg = 0;
        for (int i = 0; i < n; ++i) { const float g = dbToLin(t.automationDb(pos + i, seg)); tl[i] *= g; tr[i] *= g; }
      }
      const bool audible = !t.mute && (!anySolo || t.solo);
      // Constant-power pan law (-3 dB centre), smoothed per block.
      const double a = (clampf(t.panLane.n > 0 ? t.panLane.at(pos + n) : t.pan, -1, 1) + 1) * kPi / 4;
      float tgL = audible ? (float)(t.gain * ib::cos(a) * 1.41421356) : 0.f;
      float tgR = audible ? (float)(t.gain * ib::sin(a) * 1.41421356) : 0.f;
      if (t.phase) { tgL = -tgL; tgR = -tgR; }
      if (t.fresh) { t.curGainL = tgL; t.curGainR = tgR; t.curSend[0] = t.send[0]; t.curSend[1] = t.send[1]; t.fresh = 0; }
      float pk = 0, pkr = 0; double acc = 0;
      for (int i = 0; i < n; ++i) {
        const float fr = (float)(i + 1) / n;
        const float gl = t.curGainL + (tgL - t.curGainL) * fr, gr = t.curGainR + (tgR - t.curGainR) * fr;
        const float l = tl[i] * gl, r = tr[i] * gr;
        outL[i] += l; outR[i] += r;
        for (int bi = 0; bi < kBuses; ++bi) {
          const float sg = t.curSend[bi] + (t.send[bi] - t.curSend[bi]) * fr;
          if (sg != 0.f) { buses[bi].l[i] += l * sg; buses[bi].r[i] += r * sg; }
        }
        const float al = fabs(l), ar = fabs(r);
        if (al > pk) pk = al; if (ar > pkr) pkr = ar;
        acc += 0.5 * ((double)l * l + (double)r * r);
      }
      t.curGainL = tgL; t.curGainR = tgR; t.curSend[0] = t.send[0]; t.curSend[1] = t.send[1];
      t.peakL = pk; t.peakR = pkr; t.rms = (float)ib::sqrt(acc / n);
    }
    for (auto& b : buses) {
      b.fx.process(b.l, b.r, n);
      float pl = 0, pr = 0;
      for (int i = 0; i < n; ++i) { const float l = b.l[i] * b.gain, r = b.r[i] * b.gain; outL[i] += l; outR[i] += r; if (fabs(l) > pl) pl = fabs(l); if (fabs(r) > pr) pr = fabs(r); }
      b.peakL = pl; b.peakR = pr;
    }
    master.process(outL, outR, n);
    float pk = 0, pkr = 0; double acc = 0;
    for (int i = 0; i < n; ++i) {
      outL[i] = sanitize(outL[i] * masterGain); outR[i] = sanitize(outR[i] * masterGain);
      const float al = fabs(outL[i]), ar = fabs(outR[i]);
      if (al > pk) pk = al; if (ar > pkr) pkr = ar;
      acc += 0.5 * ((double)outL[i] * outL[i] + (double)outR[i] * outR[i]);
    }
    mPeakL = pk; mPeakR = pkr; mRms = (float)ib::sqrt(acc / n);
  }
};

}  // namespace ib
