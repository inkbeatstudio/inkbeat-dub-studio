// Time-stretch without pitch change (WSOLA, tuned for speech): 40 ms Hann frames, 50% overlap,
// ±12 ms similarity search on the mono mix; the same frame positions are applied to every channel so
// stereo stays coherent. factor > 1 makes the audio longer (slower), < 1 shorter (faster).
#pragma once
#include "ib_platform.h"

namespace ib {

inline int stretchedLength2(int n, double factor) { return (int)(n * factor + 0.5); }

/** x: `ch` planar channels of n samples; y: `ch` planar outputs with capacity m. Returns samples written. */
inline int timeStretchSpeech(const float* const* x, int ch, int n, double rate, double factor, float* const* y, int m) {
  if (n <= 0 || ch <= 0 || factor <= 0) return 0;
  const int out = stretchedLength2(n, factor) < m ? stretchedLength2(n, factor) : m;
  const int L = (int)(0.040 * rate) & ~1, H = L / 2, S = (int)(0.012 * rate);
  for (int c = 0; c < ch; ++c) for (int i = 0; i < out; ++i) y[c][i] = 0;
  if (n < L * 2) {   // too short to stretch: plain copy (padded)
    for (int c = 0; c < ch; ++c) for (int i = 0; i < out; ++i) y[c][i] = i < n ? x[c][i] : 0;
    return out;
  }
  float* win = allocArray<float>(L); float* norm = allocArray<float>(out + L); float* mono = allocArray<float>(n);
  const double pi = 3.14159265358979323846;
  for (int i = 0; i < L; ++i) win[i] = (float)(0.5 - 0.5 * cos(2 * pi * i / L));
  for (int i = 0; i < n; ++i) { float s = 0; for (int c = 0; c < ch; ++c) s += x[c][i]; mono[i] = s / ch; }
  for (int i = 0; i < out + L; ++i) norm[i] = 0;
  int prev = 0;   // input position used for the previous frame
  for (int o = 0; o < out; o += H) {
    const int nominal = (int)(o / factor);
    int best = nominal;
    if (o > 0) {
      // The natural continuation of the previous frame is prev + H; pick the candidate near the nominal
      // position whose start looks most like it (normalised cross-correlation over the overlap).
      const int ref = prev + H;
      double bestScore = -1e30;
      for (int k = -S; k <= S; k += 2) {
        const int cand = nominal + k;
        if (cand < 0 || cand + L > n || ref + H > n) continue;
        double xy = 0, yy = 1e-12;
        for (int i = 0; i < H; i += 2) { const double a = mono[ref + i], b = mono[cand + i]; xy += a * b; yy += b * b; }
        const double score = xy / sqrt(yy);
        if (score > bestScore) { bestScore = score; best = cand; }
      }
    }
    if (best < 0) best = 0;
    if (best + L > n) best = n - L;
    for (int i = 0; i < L && o + i < out; ++i) {
      const float w = win[i];
      for (int c = 0; c < ch; ++c) y[c][o + i] += x[c][best + i] * w;
      norm[o + i] += w;
    }
    prev = best;
  }
  for (int i = 0; i < out; ++i) { const float g = norm[i] > 1e-3f ? 1.0f / norm[i] : 1.0f; for (int c = 0; c < ch; ++c) y[c][i] *= g; }
  dealloc(win); dealloc(norm); dealloc(mono);
  return out;
}

}  // namespace ib
