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

}  // namespace ib
