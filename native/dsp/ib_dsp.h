// INKBEAT DUB STUDIO — shared DSP building blocks (own implementation).
// All processors are stereo-aware, allocation-free after init(), NaN-protected.
#pragma once
#include "ib_platform.h"

namespace ib {

// ---------------------------------------------------------------- Biquad ----
enum FilterType { kPeak = 0, kLowShelf = 1, kHighShelf = 2, kLowPass = 3, kHighPass = 4, kNotch = 5, kBandPass = 6 };

struct BiquadCoefs {
  double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
};

// RBJ Audio EQ Cookbook formulas.
inline BiquadCoefs designBiquad(int type, double fs, double f0, double gainDb, double q) {
  BiquadCoefs c;
  if (fs <= 0) return c;
  f0 = f0 < 10 ? 10 : (f0 > fs * 0.49 ? fs * 0.49 : f0);
  q = q < 0.05 ? 0.05 : (q > 40 ? 40 : q);
  const double A = ib::pow(10.0, gainDb / 40.0);
  const double w0 = 2.0 * kPi * f0 / fs;
  const double cw = ib::cos(w0), sw = ib::sin(w0);
  const double alpha = sw / (2.0 * q);
  double b0, b1, b2, a0, a1, a2;
  switch (type) {
    case kLowShelf: {
      const double sA = ib::sqrt(A);
      b0 = A * ((A + 1) - (A - 1) * cw + 2 * sA * alpha);
      b1 = 2 * A * ((A - 1) - (A + 1) * cw);
      b2 = A * ((A + 1) - (A - 1) * cw - 2 * sA * alpha);
      a0 = (A + 1) + (A - 1) * cw + 2 * sA * alpha;
      a1 = -2 * ((A - 1) + (A + 1) * cw);
      a2 = (A + 1) + (A - 1) * cw - 2 * sA * alpha;
      break;
    }
    case kHighShelf: {
      const double sA = ib::sqrt(A);
      b0 = A * ((A + 1) + (A - 1) * cw + 2 * sA * alpha);
      b1 = -2 * A * ((A - 1) + (A + 1) * cw);
      b2 = A * ((A + 1) + (A - 1) * cw - 2 * sA * alpha);
      a0 = (A + 1) - (A - 1) * cw + 2 * sA * alpha;
      a1 = 2 * ((A - 1) - (A + 1) * cw);
      a2 = (A + 1) - (A - 1) * cw - 2 * sA * alpha;
      break;
    }
    case kLowPass:
      b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2;
      a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
      break;
    case kHighPass:
      b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2;
      a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
      break;
    case kNotch:
      b0 = 1; b1 = -2 * cw; b2 = 1;
      a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
      break;
    case kBandPass:  // constant 0 dB peak gain
      b0 = alpha; b1 = 0; b2 = -alpha;
      a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
      break;
    case kPeak:
    default:
      b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A;
      a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A;
      break;
  }
  c.b0 = b0 / a0; c.b1 = b1 / a0; c.b2 = b2 / a0; c.a1 = a1 / a0; c.a2 = a2 / a0;
  return c;
}

// Magnitude response in dB of a biquad at frequency f.
inline double biquadMagDb(const BiquadCoefs& c, double fs, double f) {
  const double w = 2.0 * kPi * f / fs;
  const double cw = ib::cos(w), sw = ib::sin(w), c2 = ib::cos(2 * w), s2 = ib::sin(2 * w);
  const double nr = c.b0 + c.b1 * cw + c.b2 * c2, ni = -(c.b1 * sw + c.b2 * s2);
  const double dr = 1 + c.a1 * cw + c.a2 * c2, di = -(c.a1 * sw + c.a2 * s2);
  const double mag2 = (nr * nr + ni * ni) / (dr * dr + di * di + 1e-30);
  return 10.0 * ib::log(mag2 + 1e-30) / 2.302585092994046;
}

struct Biquad {  // Transposed Direct Form II, double state, 2 channels
  BiquadCoefs c;
  double z1[2] = {0, 0}, z2[2] = {0, 0};
  void reset() { z1[0] = z1[1] = z2[0] = z2[1] = 0; }
  inline float tick(int ch, float x) {
    const double y = c.b0 * x + z1[ch];
    z1[ch] = c.b1 * x - c.a1 * y + z2[ch];
    z2[ch] = c.b2 * x - c.a2 * y;
    if (!(y == y)) { reset(); return 0.0f; }
    return (float)y;
  }
};

// One-pole DC blocker: y = x - x1 + R*y1
struct DcBlocker {
  float x1[2] = {0, 0}, y1[2] = {0, 0}, R = 0.9995f;
  void init(double fs) { R = (float)(1.0 - (2.0 * kPi * 10.0 / fs)); }
  void reset() { x1[0] = x1[1] = y1[0] = y1[1] = 0; }
  inline float tick(int ch, float x) {
    float y = x - x1[ch] + R * y1[ch];
    x1[ch] = x; y1[ch] = sanitize(y);
    return y1[ch];
  }
};

inline float timeCoef(double fs, double ms) {
  if (ms <= 0.0) return 0.0f;
  return (float)ib::exp(-1.0 / (fs * ms * 0.001));
}

// ----------------------------------------------------------- Compressor ----
// Feed-forward, stereo-linked peak detector, soft knee, gain smoothing in dB.
struct Compressor {
  double fs = 48000;
  float threshold = -18, ratio = 3, knee = 6, makeup = 0;
  float aAtt = 0, aRel = 0, env = 0;  // env: current gain change in dB (<=0)
  float lastGr = 0;
  void init(double sr) { fs = sr; setTimes(10, 120); }
  void setTimes(float attackMs, float releaseMs) { aAtt = timeCoef(fs, attackMs); aRel = timeCoef(fs, releaseMs); }
  void reset() { env = 0; lastGr = 0; }
  inline float staticGain(float xDb) const {
    const float r = ratio < 1 ? 1 : ratio;
    const float d = xDb - threshold;
    float yDb;
    if (2 * d < -knee) yDb = xDb;
    else if (knee > 0 && 2 * fabs(d) <= knee) { const float t = d + knee / 2; yDb = xDb + (1 / r - 1) * t * t / (2 * knee); }
    else yDb = threshold + d / r;
    return yDb - xDb;
  }
  inline float computeGain(float detector) {
    const float xDb = linToDb(detector);
    const float target = staticGain(xDb);
    const float a = target < env ? aAtt : aRel;
    env = a * env + (1 - a) * target;
    env = sanitize(env);
    lastGr = env;
    return dbToLin(env + makeup);
  }
  void process(float* L, float* R, int n) {
    for (int i = 0; i < n; ++i) {
      const float d = maxf((float)fabs(L[i]), (float)fabs(R[i]));
      const float g = computeGain(d);
      L[i] *= g; R[i] *= g;
    }
  }
};

// --------------------------------------------------------------- Gate ----
struct Gate {
  double fs = 48000;
  float threshold = -50, rangeDb = -40;
  float aAtt = 0, aRel = 0, holdSamples = 0, holdCount = 0;
  float env = 0, gain = 1, detA = 0;
  void init(double sr) { fs = sr; setTimes(1, 80, 30); detA = timeCoef(fs, 5); }
  void setTimes(float attMs, float relMs, float holdMs) { aAtt = timeCoef(fs, attMs); aRel = timeCoef(fs, relMs); holdSamples = (float)(holdMs * fs / 1000.0); }
  void reset() { env = 0; gain = 1; holdCount = 0; }
  void process(float* L, float* R, int n) {
    const float floorG = dbToLin(rangeDb);
    const float thr = dbToLin(threshold);
    for (int i = 0; i < n; ++i) {
      const float x = maxf((float)fabs(L[i]), (float)fabs(R[i]));
      env = x > env ? x : detA * env + (1 - detA) * x;
      float target;
      if (env >= thr) { target = 1; holdCount = holdSamples; }
      else if (holdCount > 0) { target = 1; holdCount -= 1; }
      else target = floorG;
      const float a = target > gain ? aAtt : aRel;
      gain = sanitize(a * gain + (1 - a) * target);
      L[i] *= gain; R[i] *= gain;
    }
  }
};

// ------------------------------------------------------------ De-esser ----
// Wideband de-esser: band-passed sidechain drives gain reduction.
struct DeEsser {
  double fs = 48000;
  float freq = 6500, threshold = -28, ratio = 4;
  Biquad side;
  float env = 0, gr = 0, aAtt = 0, aRel = 0, lastGr = 0;
  void init(double sr) { fs = sr; aAtt = timeCoef(fs, 1); aRel = timeCoef(fs, 60); update(); }
  void update() { side.c = designBiquad(kBandPass, fs, freq, 0, 1.4); }
  void reset() { side.reset(); env = 0; gr = 0; lastGr = 0; }
  void process(float* L, float* R, int n) {
    const float r = ratio < 1 ? 1 : ratio;
    for (int i = 0; i < n; ++i) {
      const float s = 0.5f * (side.tick(0, L[i]) + side.tick(1, R[i]));
      const float a = fabs(s);
      env = a > env ? aAtt * env + (1 - aAtt) * a : aRel * env + (1 - aRel) * a;
      const float eDb = linToDb(env);
      float target = 0;
      if (eDb > threshold) target = (threshold + (eDb - threshold) / r) - eDb;
      gr = sanitize(0.99f * gr + 0.01f * target);
      lastGr = gr;
      const float g = dbToLin(gr);
      L[i] *= g; R[i] *= g;
    }
  }
};

// ------------------------------------------------------------- Limiter ----
// Look-ahead peak limiter with a hard safety clip at the ceiling.
struct Limiter {
  double fs = 48000;
  float ceilingDb = -1.0f, releaseMs = 80;
  int look = 64;
  float* buf[2] = {nullptr, nullptr};
  float* peakBuf = nullptr;
  int pos = 0;
  float gain = 1, aRel = 0, lastGr = 0;
  void init(double sr) {
    fs = sr;
    look = (int)(sr * 0.0015);
    if (look < 8) look = 8;
    buf[0] = allocArray<float>(look); buf[1] = allocArray<float>(look); peakBuf = allocArray<float>(look);
    aRel = timeCoef(fs, releaseMs);
  }
  void destroy() { dealloc(buf[0]); dealloc(buf[1]); dealloc(peakBuf); buf[0] = buf[1] = peakBuf = nullptr; }
  void reset() { if (buf[0]) { zero(buf[0], sizeof(float) * look); zero(buf[1], sizeof(float) * look); zero(peakBuf, sizeof(float) * look); } pos = 0; gain = 1; lastGr = 0; }
  void process(float* L, float* R, int n) {
    const float ceil = dbToLin(ceilingDb);
    aRel = timeCoef(fs, releaseMs);
    for (int i = 0; i < n; ++i) {
      const float inPeak = maxf((float)fabs(L[i]), (float)fabs(R[i]));
      peakBuf[pos] = inPeak;
      // peak over look-ahead window (window is small: O(look))
      float wmax = 0;
      for (int k = 0; k < look; ++k) wmax = peakBuf[k] > wmax ? peakBuf[k] : wmax;
      const float target = wmax > ceil ? ceil / wmax : 1.0f;
      if (target < gain) gain = target;  // instant attack on look-ahead peak
      else gain = aRel * gain + (1 - aRel) * target;
      const float dl = buf[0][pos], dr = buf[1][pos];
      buf[0][pos] = L[i]; buf[1][pos] = R[i];
      pos = (pos + 1) % look;
      float ol = dl * gain, orr = dr * gain;
      ol = clampf(ol, -ceil, ceil); orr = clampf(orr, -ceil, ceil);
      L[i] = sanitize(ol); R[i] = sanitize(orr);
      lastGr = linToDb(gain);
    }
  }
  int latency() const { return look; }
};

// --------------------------------------------------------- Saturation ----
struct Saturation {
  float drive = 0, mix = 1;  // drive dB
  void process(float* L, float* R, int n) {
    const float g = dbToLin(drive);
    const float norm = 1.0f / (float)tanh_(g);
    for (int i = 0; i < n; ++i) {
      const float wl = (float)tanh_(L[i] * g) * norm, wr = (float)tanh_(R[i] * g) * norm;
      L[i] = L[i] * (1 - mix) + wl * mix; R[i] = R[i] * (1 - mix) + wr * mix;
    }
  }
  static double tanh_(double x) {
    if (x > 9) return 1; if (x < -9) return -1;
    const double e = ib::exp(2 * x);
    return (e - 1) / (e + 1);
  }
};

// -------------------------------------------------------------- Delay ----
struct Delay {
  double fs = 48000;
  float timeMs = 250, feedback = 0.3f, mix = 0.2f;
  float* line[2] = {nullptr, nullptr};
  int size = 0, pos = 0;
  void init(double sr) { fs = sr; }
  bool ready() const { return line[0] != nullptr; }
  void ensure() { if (!line[0]) { size = (int)(fs * 2.0) + 4; line[0] = allocArray<float>(size); line[1] = allocArray<float>(size); pos = 0; } }
  void destroy() { if (line[0]) { dealloc(line[0]); dealloc(line[1]); } line[0] = line[1] = nullptr; }
  void reset() { if (line[0]) { zero(line[0], sizeof(float) * size); zero(line[1], sizeof(float) * size); } pos = 0; }
  void process(float* L, float* R, int n) {
    if (!line[0]) return;
    int d = (int)(timeMs * fs / 1000.0);
    d = clampi(d, 1, size - 1);
    const float fb = clampf(feedback, 0, 0.95f);
    for (int i = 0; i < n; ++i) {
      int rp = pos - d; if (rp < 0) rp += size;
      const float yl = line[0][rp], yr = line[1][rp];
      line[0][pos] = sanitize(L[i] + yl * fb);
      line[1][pos] = sanitize(R[i] + yr * fb);
      pos = (pos + 1) % size;
      L[i] = L[i] * (1 - mix) + yl * mix; R[i] = R[i] * (1 - mix) + yr * mix;
    }
  }
};

// ------------------------------------------------------------- Reverb ----
// Schroeder/Moorer-style: 8 damped combs + 4 allpasses per channel.
struct Reverb {
  static constexpr int kCombs = 8, kAll = 4;
  double fs = 48000;
  float size = 0.6f, damp = 0.4f, mix = 0.2f, predelayMs = 10;
  float* comb[2][kCombs]; int combLen[2][kCombs]; int combPos[2][kCombs]; float combStore[2][kCombs];
  float* ap[2][kAll]; int apLen[2][kAll]; int apPos[2][kAll];
  float* pre[2] = {nullptr, nullptr}; int preSize = 0, prePos = 0;
  bool allocated = false;
  void init(double sr) { fs = sr; }
  bool ready() const { return allocated; }
  void ensure() {
    if (allocated) return;
    const double sr = fs;
    static const int combT[kCombs] = {1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617};
    static const int apT[kAll] = {556, 441, 341, 225};
    const double sc = sr / 44100.0;
    for (int ch = 0; ch < 2; ++ch) {
      const int spread = ch ? 23 : 0;
      for (int k = 0; k < kCombs; ++k) { combLen[ch][k] = (int)((combT[k] + spread) * sc); comb[ch][k] = allocArray<float>(combLen[ch][k]); combPos[ch][k] = 0; combStore[ch][k] = 0; }
      for (int k = 0; k < kAll; ++k) { apLen[ch][k] = (int)((apT[k] + spread) * sc); ap[ch][k] = allocArray<float>(apLen[ch][k]); apPos[ch][k] = 0; }
    }
    preSize = (int)(sr * 0.25) + 2; pre[0] = allocArray<float>(preSize); pre[1] = allocArray<float>(preSize);
    prePos = 0; allocated = true;
  }
  void destroy() {
    if (!allocated) return;
    allocated = false;
    for (int ch = 0; ch < 2; ++ch) { for (int k = 0; k < kCombs; ++k) dealloc(comb[ch][k]); for (int k = 0; k < kAll; ++k) dealloc(ap[ch][k]); dealloc(pre[ch]); }
  }
  void reset() {
    if (!allocated) return;
    for (int ch = 0; ch < 2; ++ch) {
      for (int k = 0; k < kCombs; ++k) { zero(comb[ch][k], sizeof(float) * combLen[ch][k]); combStore[ch][k] = 0; combPos[ch][k] = 0; }
      for (int k = 0; k < kAll; ++k) { zero(ap[ch][k], sizeof(float) * apLen[ch][k]); apPos[ch][k] = 0; }
      zero(pre[ch], sizeof(float) * preSize);
    }
    prePos = 0;
  }
  void process(float* L, float* R, int n) {
    if (!allocated) return;
    const float fb = 0.70f + 0.28f * clampf(size, 0, 1);
    const float dmp = clampf(damp, 0, 1) * 0.4f;
    int pd = clampi((int)(predelayMs * fs / 1000.0), 0, preSize - 1);
    for (int i = 0; i < n; ++i) {
      float inp[2] = {L[i], R[i]}, wet[2];
      int rp = prePos - pd; if (rp < 0) rp += preSize;
      for (int ch = 0; ch < 2; ++ch) { pre[ch][prePos] = inp[ch]; }
      const float x = 0.015f * (pre[0][rp] + pre[1][rp]);
      for (int ch = 0; ch < 2; ++ch) {
        float acc = 0;
        for (int k = 0; k < kCombs; ++k) {
          float* b = comb[ch][k]; int& p = combPos[ch][k];
          const float y = b[p];
          combStore[ch][k] = sanitize(y * (1 - dmp) + combStore[ch][k] * dmp);
          b[p] = sanitize(x + combStore[ch][k] * fb);
          if (++p >= combLen[ch][k]) p = 0;
          acc += y;
        }
        for (int k = 0; k < kAll; ++k) {
          float* b = ap[ch][k]; int& p = apPos[ch][k];
          const float bo = b[p];
          const float y = -acc + bo;
          b[p] = sanitize(acc + bo * 0.5f);
          if (++p >= apLen[ch][k]) p = 0;
          acc = y;
        }
        wet[ch] = acc;
      }
      prePos = (prePos + 1) % preSize;
      L[i] = inp[0] * (1 - mix) + wet[0] * mix;
      R[i] = inp[1] * (1 - mix) + wet[1] * mix;
    }
  }
};

// ---------------------------------------------------------------- FFT ----
// In-place iterative radix-2 complex FFT. n must be a power of two.
inline void fft(float* re, float* im, int n, bool inverse) {
  for (int i = 1, j = 0; i < n; ++i) {
    int bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { float t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (int len = 2; len <= n; len <<= 1) {
    const double ang = 2 * kPi / len * (inverse ? 1 : -1);
    const double wr = ib::cos(ang), wi = ib::sin(ang);
    for (int i = 0; i < n; i += len) {
      double cr = 1, ci = 0;
      for (int k = 0; k < len / 2; ++k) {
        const int a = i + k, b = i + k + len / 2;
        const double xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = (float)(re[a] - xr); im[b] = (float)(im[a] - xi);
        re[a] = (float)(re[a] + xr); im[a] = (float)(im[a] + xi);
        const double ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
  if (inverse) for (int i = 0; i < n; ++i) { re[i] /= n; im[i] /= n; }
}

}  // namespace ib
