// INKBEAT DUB STUDIO — loudness (ITU-R BS.1770-4 / EBU R128), true peak,
// signal statistics and STFT spectral denoise. Own implementation.
#pragma once
#include "ib_dsp.h"

namespace ib {

// K-weighting coefficients for arbitrary sample rate (BS.1770 pre-filter + RLB).
inline void kWeighting(double fs, BiquadCoefs& shelf, BiquadCoefs& hp) {
  {
    const double f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
    const double K = ib::tan(kPi * f0 / fs);
    const double Vh = ib::pow(10.0, G / 20.0), Vb = ib::pow(Vh, 0.4996667741545416);
    const double a0 = 1.0 + K / Q + K * K;
    shelf.b0 = (Vh + Vb * K / Q + K * K) / a0;
    shelf.b1 = 2.0 * (K * K - Vh) / a0;
    shelf.b2 = (Vh - Vb * K / Q + K * K) / a0;
    shelf.a1 = 2.0 * (K * K - 1.0) / a0;
    shelf.a2 = (1.0 - K / Q + K * K) / a0;
  }
  {
    const double f0 = 38.13547087602444, Q = 0.5003270373238773;
    const double K = ib::tan(kPi * f0 / fs);
    const double a0 = 1.0 + K / Q + K * K;
    hp.b0 = 1.0; hp.b1 = -2.0; hp.b2 = 1.0;
    hp.a1 = 2.0 * (K * K - 1.0) / a0;
    hp.a2 = (1.0 - K / Q + K * K) / a0;
  }
}

inline void sortFloats(float* a, int n) {  // heap sort, no allocation
  auto sift = [&](int start, int end) {
    int root = start;
    while (2 * root + 1 <= end) {
      int child = 2 * root + 1, sw = root;
      if (a[sw] < a[child]) sw = child;
      if (child + 1 <= end && a[sw] < a[child + 1]) sw = child + 1;
      if (sw == root) return;
      float t = a[root]; a[root] = a[sw]; a[sw] = t; root = sw;
    }
  };
  for (int s = (n - 2) / 2; s >= 0; --s) sift(s, n - 1);
  for (int e = n - 1; e > 0; --e) { float t = a[0]; a[0] = a[e]; a[e] = t; sift(0, e - 1); }
}

struct AnalysisResult {
  float peakDb, rmsDb, integratedLufs, lra, truePeakDb, dcOffset, noiseFloorDb, crestDb;
  float momentaryMaxLufs, shortTermMaxLufs;
  float clippedSamples, durationSec;
};
static_assert(sizeof(AnalysisResult) == 12 * 4, "AnalysisResult layout is part of the ABI");

// 4x oversampled true-peak estimate using a windowed-sinc interpolator (48 taps).
inline float truePeak(const float* x, int n) {
  constexpr int kTaps = 12;  // per side
  float peak = 0;
  for (int i = 0; i < n; ++i) { const float a = (float)fabs(x[i]); if (a > peak) peak = a; }
  // Interpolated phases
  static double coef[3][2 * kTaps];
  static bool ready = false;
  if (!ready) {
    for (int p = 1; p <= 3; ++p) {
      const double frac = p / 4.0;
      for (int k = -kTaps + 1; k <= kTaps; ++k) {
        const double t = k - frac;  // distance from sample index
        const double sinc = (t == 0) ? 1.0 : ib::sin(kPi * t) / (kPi * t);
        const double w = 0.5 * (1 + ib::cos(kPi * t / (kTaps + 0.5)));
        coef[p - 1][k + kTaps - 1] = sinc * w;
      }
    }
    ready = true;
  }
  for (int i = kTaps; i < n - kTaps; ++i) {
    for (int p = 0; p < 3; ++p) {
      double acc = 0;
      for (int k = -kTaps + 1; k <= kTaps; ++k) acc += x[i + k] * coef[p][k + kTaps - 1];
      const float a = (float)fabs(acc);
      if (a > peak) peak = a;
    }
  }
  return peak;
}

// Full offline analysis of a mono or stereo buffer (R may be null).
inline void analyze(const float* L, const float* R, int n, double fs, AnalysisResult& out) {
  zero(&out, sizeof(out));
  out.durationSec = (float)(n / fs);
  if (n <= 0) { out.peakDb = out.rmsDb = out.integratedLufs = out.truePeakDb = out.noiseFloorDb = -200; return; }
  double sumSq = 0, sum = 0; float peak = 0; int clipped = 0;
  for (int i = 0; i < n; ++i) {
    const float l = L[i], r = R ? R[i] : L[i];
    const float a = maxf((float)fabs(l), (float)fabs(r));
    if (a > peak) peak = a;
    if (a >= 0.9999f) clipped++;
    sumSq += 0.5 * ((double)l * l + (double)r * r);
    sum += 0.5 * (l + r);
  }
  out.peakDb = linToDb(peak);
  const double rms = ib::sqrt(sumSq / n);
  out.rmsDb = linToDb((float)rms);
  out.crestDb = out.peakDb - out.rmsDb;
  out.dcOffset = (float)(sum / n);
  out.clippedSamples = (float)clipped;
  out.truePeakDb = linToDb(maxf(truePeak(L, n), R ? truePeak(R, n) : 0));

  // K-weighted mean square per 100 ms hop.
  BiquadCoefs sh, hp; kWeighting(fs, sh, hp);
  Biquad f1, f2; f1.c = sh; f2.c = hp;
  const int hop = (int)(fs * 0.1);
  const int hops = n / hop;
  const int chans = R ? 2 : 1;
  float* hopMs = allocArray<float>(hops + 1);
  for (int h = 0; h < hops; ++h) {
    double acc = 0;
    for (int i = h * hop; i < (h + 1) * hop; ++i) {
      for (int ch = 0; ch < chans; ++ch) {
        const float x = ch ? R[i] : L[i];
        const float y = f2.tick(ch, f1.tick(ch, x));
        acc += (double)y * y;
      }
    }
    hopMs[h] = (float)(acc / hop);  // channel sum (G=1 for L/R)
  }
  auto toLufs = [](double ms) { return (float)(-0.691 + 10.0 * ib::log(ms + 1e-30) / 2.302585092994046); };
  // 400 ms momentary blocks (4 hops), 3 s short-term (30 hops)
  const int nb = hops >= 4 ? hops - 3 : 0;
  float* blk = allocArray<float>(nb + 1);
  float mMax = -200;
  for (int b = 0; b < nb; ++b) { double s = 0; for (int k = 0; k < 4; ++k) s += hopMs[b + k]; blk[b] = (float)(s / 4); const float lu = toLufs(blk[b]); if (lu > mMax) mMax = lu; }
  out.momentaryMaxLufs = nb ? mMax : -200;
  // Integrated with absolute (-70) and relative (-10 LU) gates.
  double s1 = 0; int c1 = 0;
  for (int b = 0; b < nb; ++b) if (toLufs(blk[b]) > -70) { s1 += blk[b]; c1++; }
  if (c1 == 0) out.integratedLufs = -200;
  else {
    const float rel = toLufs(s1 / c1) - 10;
    double s2 = 0; int c2 = 0;
    for (int b = 0; b < nb; ++b) { const float lu = toLufs(blk[b]); if (lu > -70 && lu > rel) { s2 += blk[b]; c2++; } }
    out.integratedLufs = c2 ? toLufs(s2 / c2) : -200;
  }
  // Short-term + LRA (EBU Tech 3342): gates -70 abs, -20 rel; 10th..95th percentile.
  const int ns = hops >= 30 ? hops - 29 : 0;
  float* st = allocArray<float>(ns + 1);
  float sMax = -200; int cnt = 0; double sAcc = 0; int sCnt = 0;
  for (int b = 0; b < ns; ++b) {
    double s = 0; for (int k = 0; k < 30; ++k) s += hopMs[b + k];
    const float lu = toLufs(s / 30);
    if (lu > sMax) sMax = lu;
    if (lu > -70) { st[cnt++] = lu; sAcc += s / 30; sCnt++; }
  }
  out.shortTermMaxLufs = ns ? sMax : -200;
  out.lra = 0;
  if (sCnt > 1) {
    const float relG = toLufs(sAcc / sCnt) - 20;
    int m = 0; for (int i = 0; i < cnt; ++i) if (st[i] > relG) st[m++] = st[i];
    if (m > 1) { sortFloats(st, m); const int lo = (int)(0.10 * (m - 1) + 0.5), hi = (int)(0.95 * (m - 1) + 0.5); out.lra = st[hi] - st[lo]; }
  }
  // Noise floor: 10th percentile of 50 ms RMS frames (unweighted).
  const int fr = (int)(fs * 0.05); const int nf = n / (fr > 0 ? fr : 1);
  if (nf > 0) {
    float* fm = allocArray<float>(nf);
    for (int f = 0; f < nf; ++f) {
      double a = 0; for (int i = f * fr; i < (f + 1) * fr; ++i) { const float l = L[i], r = R ? R[i] : l; a += 0.5 * ((double)l * l + (double)r * r); }
      fm[f] = linToDb((float)ib::sqrt(a / fr));
    }
    sortFloats(fm, nf);
    out.noiseFloorDb = fm[(int)(0.1 * (nf - 1))];
    dealloc(fm);
  } else out.noiseFloorDb = out.rmsDb;
  dealloc(hopMs); dealloc(blk); dealloc(st);
}

// Min/max peaks for waveform display: out has 2*ceil(n/spp) floats.
inline int computePeaks(const float* x, int n, int spp, float* out) {
  if (spp < 1) spp = 1;
  int k = 0;
  for (int i = 0; i < n; i += spp) {
    float mn = 0, mx = 0; const int e = i + spp < n ? i + spp : n;
    for (int j = i; j < e; ++j) { if (x[j] < mn) mn = x[j]; if (x[j] > mx) mx = x[j]; }
    out[2 * k] = mn; out[2 * k + 1] = mx; k++;
  }
  return k;
}

// STFT spectral-subtraction denoiser. Noise profile is learned from
// [noiseStart, noiseStart+noiseLen). Processes x in place (mono).
// reductionDb bounds the attenuation (spectral floor) to limit artifacts.
inline int spectralDenoise(float* x, int n, int noiseStart, int noiseLen, float reductionDb, float sensitivity) {
  constexpr int N = 2048, H = 512;
  if (n < N || noiseLen < N) return -1;
  if (noiseStart < 0 || noiseStart + noiseLen > n) return -2;
  float* win = allocArray<float>(N);
  float* re = allocArray<float>(N); float* im = allocArray<float>(N);
  float* noise = allocArray<float>(N / 2 + 1);
  float* prevG = allocArray<float>(N / 2 + 1);
  float* out = allocArray<float>(n + N);
  float* norm = allocArray<float>(n + N);
  for (int i = 0; i < N; ++i) win[i] = (float)(0.5 - 0.5 * ib::cos(2 * kPi * i / N));
  int frames = 0;
  for (int s = noiseStart; s + N <= noiseStart + noiseLen; s += H) {
    for (int i = 0; i < N; ++i) { re[i] = x[s + i] * win[i]; im[i] = 0; }
    fft(re, im, N, false);
    for (int b = 0; b <= N / 2; ++b) noise[b] += (float)ib::sqrt(re[b] * re[b] + im[b] * im[b]);
    frames++;
  }
  for (int b = 0; b <= N / 2; ++b) { noise[b] /= frames; prevG[b] = 1; }
  const float floorG = dbToLin(-fabs(reductionDb));
  const float alpha = clampf(sensitivity, 0.5f, 4.0f);
  for (int s = 0; s + N <= n + N - H; s += H) {
    for (int i = 0; i < N; ++i) { const int k = s + i; re[i] = (k < n ? x[k] : 0) * win[i]; im[i] = 0; }
    fft(re, im, N, false);
    for (int b = 0; b <= N / 2; ++b) {
      const float mag = (float)ib::sqrt(re[b] * re[b] + im[b] * im[b]) + 1e-12f;
      float g = 1.0f - alpha * noise[b] / mag;
      if (g < floorG) g = floorG;
      g = 0.6f * g + 0.4f * prevG[b];  // temporal smoothing reduces musical noise
      prevG[b] = g;
      re[b] *= g; im[b] *= g;
      if (b > 0 && b < N / 2) { re[N - b] = re[b]; im[N - b] = -im[b]; }
    }
    fft(re, im, N, true);
    for (int i = 0; i < N; ++i) { out[s + i] += re[i] * win[i]; norm[s + i] += win[i] * win[i]; }
  }
  for (int i = 0; i < n; ++i) x[i] = norm[i] > 1e-6f ? sanitize(out[i] / norm[i]) : 0.0f;
  dealloc(win); dealloc(re); dealloc(im); dealloc(noise); dealloc(prevG); dealloc(out); dealloc(norm);
  return 0;
}

}  // namespace ib
