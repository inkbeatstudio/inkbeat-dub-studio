// INKBEAT DUB STUDIO — offline restoration & editing DSP (own implementation):
// dehum (harmonic notches), declick (residual detector + Hermite repair),
// WSOLA time-stretch, pitch shift (stretch + Catmull-Rom resample), spectrogram.
#pragma once
#include "ib_analysis.h"

namespace ib {

// ---- Dehum: cascade of notches at f0, 2f0, ... (processed in place, mono) ----
inline int dehum(float* x, int n, double fs, double f0, int harmonics, double q) {
  if (n <= 0 || f0 < 20 || f0 > 1000) return -1;
  harmonics = clampi(harmonics, 1, 40);
  int used = 0;
  for (int k = 1; k <= harmonics; ++k) {
    const double f = f0 * k;
    if (f >= fs * 0.45) break;
    Biquad b; b.c = designBiquad(kNotch, fs, f, 0, q * (k == 1 ? 1.0 : 1.0 + 0.15 * k));
    for (int i = 0; i < n; ++i) x[i] = b.tick(0, x[i]);
    used++;
  }
  return used;
}

// ---- Declick ----------------------------------------------------------------
// Detects impulsive outliers in the second-order residual relative to local
// energy and repairs each region with cubic Hermite interpolation.
inline int declick(float* x, int n, float threshold, int maxWidth) {
  if (n < 16) return 0;
  threshold = clampf(threshold, 2.0f, 50.0f);
  maxWidth = clampi(maxWidth, 2, 512);
  const int W = 512;
  float* r = allocArray<float>(n);
  double* pre = allocArray<double>(n + 1);
  for (int i = 1; i < n - 1; ++i) r[i] = x[i] - 0.5f * (x[i - 1] + x[i + 1]);
  for (int i = 0; i < n; ++i) pre[i + 1] = pre[i] + (double)r[i] * r[i];
  const float t2 = threshold * threshold;
  int regions = 0, i = 2;
  while (i < n - 2) {
    const int a0 = i - W / 2 < 0 ? 0 : i - W / 2, b0 = i + W / 2 > n ? n : i + W / 2;
    const double mean = (pre[b0] - pre[a0]) / (b0 - a0);
    const double e = (double)r[i] * r[i];
    if (e > t2 * mean && fabs(r[i]) > 1e-4) {
      int a = i, b = i;
      // extend while neighbours are also outliers (gap tolerance 3)
      int j = i + 1, gap = 0;
      while (j < n - 2 && j - a < maxWidth * 2) {
        if ((double)r[j] * r[j] > t2 * mean * 0.25) { b = j; gap = 0; } else if (++gap > 3) break;
        ++j;
      }
      a -= 2; b += 2;
      if (a < 2) a = 2; if (b > n - 3) b = n - 3;
      if (b - a + 1 <= maxWidth) {
        // Hermite between x[a-1] and x[b+1] with slopes from outer neighbours
        const float p0 = x[a - 1], p1 = x[b + 1];
        const float m0 = x[a - 1] - x[a - 2], m1 = x[b + 2] - x[b + 1];
        const int len = b - a + 2;
        for (int k = a; k <= b; ++k) {
          const float t = (float)(k - (a - 1)) / len, t2b = t * t, t3 = t2b * t;
          x[k] = (2 * t3 - 3 * t2b + 1) * p0 + (t3 - 2 * t2b + t) * m0 * len + (-2 * t3 + 3 * t2b) * p1 + (t3 - t2b) * m1 * len;
        }
        regions++;
      }
      i = b + 3;
      continue;
    }
    ++i;
  }
  dealloc(r); dealloc(pre);
  return regions;
}

// ---- Resampling (Catmull-Rom) ------------------------------------------------
inline void resampleCubic(const float* x, int n, float* y, int m) {
  if (n <= 0 || m <= 0) return;
  const double step = (double)n / m;
  for (int j = 0; j < m; ++j) {
    const double pos = j * step;
    const int i = (int)pos; const float t = (float)(pos - i);
    auto at = [&](int k) { return x[k < 0 ? 0 : (k >= n ? n - 1 : k)]; };
    const float p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    y[j] = 0.5f * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);
  }
}

// ---- WSOLA time-stretch: y has exactly m samples (ratio = m / n) ------------
inline int timeStretch(const float* x, int n, float* y, int m, int N) {
  if (n <= 0 || m <= 0) return -1;
  if (N < 128) N = 128;
  N &= ~1;
  if (n < N * 2) { resampleCubic(x, n, y, m); return 1; }  // too short: plain resample
  const int H = N / 2, tol = N / 4, L = N / 2;
  const double ratio = (double)m / n;
  float* w = allocArray<float>(N);
  float* acc = allocArray<float>(m + N);
  float* nrm = allocArray<float>(m + N);
  for (int i = 0; i < N; ++i) w[i] = (float)(0.5 - 0.5 * ib::cos(2 * kPi * i / N));
  int prev = 0;
  for (int k = 0; (long long)k * H < m; ++k) {
    const int outPos = k * H;
    int best = 0;
    if (k > 0) {
      const int nominal = (int)(outPos / ratio);
      const int ref = prev + H;
      double bestC = -1e30;
      for (int d = -tol; d <= tol; d += 2) {
        int s = nominal + d;
        if (s < 0 || s > n - N) continue;
        if (ref + L > n) { best = s; break; }
        double c = 0, e = 1e-12;
        for (int i = 0; i < L; i += 2) { c += (double)x[s + i] * x[ref + i]; e += (double)x[s + i] * x[s + i]; }
        c /= ib::sqrt(e);
        if (c > bestC) { bestC = c; best = s; }
      }
      if (bestC == -1e30) { best = nominal < 0 ? 0 : (nominal > n - N ? n - N : nominal); }
    }
    for (int i = 0; i < N && outPos + i < m + N; ++i) { acc[outPos + i] += x[best + i] * w[i]; nrm[outPos + i] += w[i]; }
    prev = best;
  }
  for (int i = 0; i < m; ++i) y[i] = nrm[i] > 1e-3f ? sanitize(acc[i] / nrm[i]) : 0.0f;
  dealloc(w); dealloc(acc); dealloc(nrm);
  return 0;
}

// ---- Pitch shift (keeps duration): stretch by 2^(s/12), then resample to n ----
inline int pitchShift(const float* x, int n, float* y, double semitones, int N) {
  if (n <= 0) return -1;
  semitones = semitones < -24 ? -24 : (semitones > 24 ? 24 : semitones);
  const double f = ib::pow(2.0, semitones / 12.0);
  const int m = (int)(n * f + 0.5);
  float* tmp = allocArray<float>(m);
  const int rc = timeStretch(x, n, tmp, m, N);
  if (rc >= 0) resampleCubic(tmp, m, y, n);
  dealloc(tmp);
  return rc;
}

// ---- Spectrogram (dB magnitude, frames x fftSize/2) -------------------------
inline int spectrogram(const float* x, int n, int fftSize, int hop, float* out, int maxFrames) {
  if (fftSize < 64 || (fftSize & (fftSize - 1)) || hop < 1 || n < fftSize) return 0;
  int frames = 1 + (n - fftSize) / hop;
  if (frames > maxFrames) frames = maxFrames;
  float* re = allocArray<float>(fftSize); float* im = allocArray<float>(fftSize); float* w = allocArray<float>(fftSize);
  for (int i = 0; i < fftSize; ++i) w[i] = (float)(0.5 - 0.5 * ib::cos(2 * kPi * i / fftSize));
  const int bins = fftSize / 2;
  const double norm = 2.0 / (fftSize * 0.5);
  for (int f = 0; f < frames; ++f) {
    const int s = (int)((long long)f * (n - fftSize) / (frames > 1 ? frames - 1 : 1));
    for (int i = 0; i < fftSize; ++i) { re[i] = x[s + i] * w[i]; im[i] = 0; }
    fft(re, im, fftSize, false);
    for (int b = 0; b < bins; ++b) out[f * bins + b] = linToDb((float)(ib::sqrt(re[b] * re[b] + im[b] * im[b]) * norm));
  }
  dealloc(re); dealloc(im); dealloc(w);
  return frames;
}


// ---- STFT helper: per-frame callback modifies (re, im) bins, overlap-add ----
template <typename F>
inline void stftProcess(float* x, int n, int N, int H, F&& fn) {
  float* w = allocArray<float>(N); float* re = allocArray<float>(N); float* im = allocArray<float>(N);
  float* out = allocArray<float>(n + N); float* nrm = allocArray<float>(n + N);
  for (int i = 0; i < N; ++i) w[i] = (float)(0.5 - 0.5 * ib::cos(2 * kPi * i / N));
  int frame = 0;
  for (int s = -N + H; s < n; s += H, ++frame) {
    for (int i = 0; i < N; ++i) { const int k = s + i; re[i] = (k >= 0 && k < n ? x[k] : 0) * w[i]; im[i] = 0; }
    fft(re, im, N, false);
    fn(re, im, frame);
    for (int b = 1; b < N / 2; ++b) { re[N - b] = re[b]; im[N - b] = -im[b]; }
    im[0] = 0; im[N / 2] = 0;
    fft(re, im, N, true);
    for (int i = 0; i < N; ++i) { const int k = s + i; if (k >= 0 && k < n) { out[k] += re[i] * w[i]; nrm[k] += w[i] * w[i]; } }
  }
  for (int i = 0; i < n; ++i) x[i] = nrm[i] > 1e-6f ? sanitize(out[i] / nrm[i]) : 0.0f;
  dealloc(w); dealloc(re); dealloc(im); dealloc(out); dealloc(nrm);
}

// Average power spectrum (N/2+1 bins).
inline void averageSpectrum(const float* x, int n, int N, float* pw) {
  float* w = allocArray<float>(N); float* re = allocArray<float>(N); float* im = allocArray<float>(N);
  for (int i = 0; i < N; ++i) w[i] = (float)(0.5 - 0.5 * ib::cos(2 * kPi * i / N));
  for (int b = 0; b <= N / 2; ++b) pw[b] = 0;
  int frames = 0;
  for (int s = 0; s + N <= n; s += N / 2, ++frames) {
    for (int i = 0; i < N; ++i) { re[i] = x[s + i] * w[i]; im[i] = 0; }
    fft(re, im, N, false);
    for (int b = 0; b <= N / 2; ++b) pw[b] += re[b] * re[b] + im[b] * im[b];
  }
  for (int b = 0; b <= N / 2; ++b) pw[b] = frames ? pw[b] / frames : 0;
  dealloc(w); dealloc(re); dealloc(im);
}

// ---- Match EQ: make `x` spectrally resemble `ref` (smoothed 1/3-octave curve,
// clamped to +-maxDb, level-neutral in 200 Hz-4 kHz). Writes the curve (dB per
// bin, N/2+1) to curveOut if given. Returns 0 or negative on error.
inline int matchEq(float* x, int n, const float* ref, int nRef, double fs, float maxDb, float* curveOut) {
  constexpr int N = 4096;
  if (n < N || nRef < N) return -1;
  maxDb = clampf(maxDb, 1, 24);
  float* a = allocArray<float>(N / 2 + 1); float* b = allocArray<float>(N / 2 + 1); float* g = allocArray<float>(N / 2 + 1);
  averageSpectrum(x, n, N, a); averageSpectrum(ref, nRef, N, b);
  const double binHz = fs / N;
  // 1/3-octave smoothing in log-frequency
  for (int k = 1; k <= N / 2; ++k) {
    const double f = k * binHz, lo = f / 1.122, hi = f * 1.122;
    int k0 = (int)(lo / binHz), k1 = (int)(hi / binHz) + 1; if (k0 < 1) k0 = 1; if (k1 > N / 2) k1 = N / 2;
    double sa = 0, sb = 0; for (int j = k0; j <= k1; ++j) { sa += a[j]; sb += b[j]; }
    g[k] = (float)(10.0 * ib::log((sb + 1e-20) / (sa + 1e-20)) / 2.302585092994046);
  }
  g[0] = g[1];
  double sum = 0; int cnt = 0;
  for (int k = 1; k <= N / 2; ++k) { const double f = k * binHz; if (f >= 200 && f <= 4000) { sum += g[k]; cnt++; } }
  const float off = cnt ? (float)(sum / cnt) : 0;
  for (int k = 0; k <= N / 2; ++k) g[k] = clampf(g[k] - off, -maxDb, maxDb);
  if (curveOut) for (int k = 0; k <= N / 2; ++k) curveOut[k] = g[k];
  for (int k = 0; k <= N / 2; ++k) g[k] = dbToLin(g[k]);
  stftProcess(x, n, N, N / 4, [&](float* re, float* im, int) { for (int k = 0; k <= N / 2; ++k) { re[k] *= g[k]; im[k] *= g[k]; } });
  dealloc(a); dealloc(b); dealloc(g);
  return 0;
}

// ---- Dereverb: late-reverberation spectral suppression (statistical model:
// late power ~ exp-decayed power from T_d earlier). rt60 in seconds.
inline int dereverb(float* x, int n, double fs, float rt60, float reductionDb) {
  constexpr int N = 1024, H = 256;
  if (n < N) return -1;
  rt60 = clampf(rt60, 0.1f, 5.0f);
  const float floorG = dbToLin(-fabs(reductionDb));
  const double Td = 0.05;                       // late reverb starts ~50 ms after direct sound
  const int lagFrames = (int)(Td * fs / H + 0.5) < 1 ? 1 : (int)(Td * fs / H + 0.5);
  const float decay = (float)ib::exp(-2.0 * 6.9078 * Td / rt60);
  const int bins = N / 2 + 1, hist = lagFrames + 1;
  float* ring = allocArray<float>(bins * hist); float* sm = allocArray<float>(bins); float* prevG = allocArray<float>(bins);
  for (int k = 0; k < bins; ++k) prevG[k] = 1;
  stftProcess(x, n, N, H, [&](float* re, float* im, int frame) {
    float* cur = ring + (frame % hist) * bins;
    const float* past = ring + ((frame + 1) % hist) * bins;   // = frame - lagFrames
    for (int k = 0; k < bins; ++k) {
      const float p = re[k] * re[k] + im[k] * im[k];
      sm[k] = 0.6f * sm[k] + 0.4f * p;
      const float late = frame >= lagFrames ? decay * past[k] : 0.f;
      float gk = 1.0f - late / (p + 1e-12f);
      if (gk < floorG) gk = floorG;
      gk = 0.5f * gk + 0.5f * prevG[k]; prevG[k] = gk;
      re[k] *= gk; im[k] *= gk;
      cur[k] = sm[k];
    }
  });
  dealloc(ring); dealloc(sm); dealloc(prevG);
  return 0;
}

}  // namespace ib
