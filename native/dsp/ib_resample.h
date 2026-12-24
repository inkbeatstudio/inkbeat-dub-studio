// Anti-aliased polyphase windowed-sinc resampler for analysis (any rate ratio).
// Only output samples are computed (a 48k->16k pass costs n/3 dot products of 64 taps), and the
// inner dot product is a plain loop the compiler vectorises (wasm SIMD128 / host SSE/NEON).
#pragma once
#include "ib_platform.h"

namespace ib {

struct SincTable {
  static constexpr int kTaps = 64, kPhases = 512;
  float* h = nullptr;  // [kPhases + 1][kTaps]
  void build(double cutoff /* cycles per input sample, < 0.5 */) {
    h = allocArray<float>((size_t)(kPhases + 1) * kTaps);
    const double pi = 3.14159265358979323846;
    for (int p = 0; p <= kPhases; ++p) {
      const double frac = (double)p / kPhases;
      float* row = h + (size_t)p * kTaps;
      double sum = 0;
      for (int k = 0; k < kTaps; ++k) {
        const double x = (k - (kTaps / 2 - 1)) - frac;           // distance from the output position
        const double s = x == 0 ? 2 * cutoff : sin(2 * pi * cutoff * x) / (pi * x);
        const double wpos = (x + kTaps / 2.0) / kTaps;           // 0..1 across the window
        const double w = 0.42 - 0.5 * cos(2 * pi * wpos) + 0.08 * cos(4 * pi * wpos);  // Blackman
        row[k] = (float)(s * w); sum += s * w;
      }
      for (int k = 0; k < kTaps; ++k) row[k] = (float)(row[k] / sum);
    }
  }
  void destroy() { dealloc(h); h = nullptr; }
};

/** Resample x (n samples at `from` Hz) into y (capacity m) at `to` Hz. Output sample i sits at input
 *  position start + i * from / to, which lets callers process long audio in chunks with context.
 *  Returns samples written. */
inline int resampleSinc(const float* x, int n, double from, double to, float* y, int m, double start = 0) {
  if (n <= 0 || m <= 0 || from <= 0 || to <= 0) return 0;
  const double ratio = from / to;
  int out = (int)(((double)n - start) / ratio + 1e-9);
  if (out > m) out = m;
  if (out < 0) out = 0;
  SincTable t;
  t.build(0.45 * (to < from ? to / from : 1.0));
  constexpr int T = SincTable::kTaps, P = SincTable::kPhases, half = T / 2 - 1;
  for (int i = 0; i < out; ++i) {
    const double pos = start + i * ratio;
    const int base = (int)pos;
    const int phase = (int)((pos - base) * P + 0.5);
    const float* h = t.h + (size_t)phase * T;
    const int j0 = base - half;
    float acc = 0;
    if (j0 >= 0 && j0 + T <= n) {
      const float* xs = x + j0;
      float a0 = 0, a1 = 0, a2 = 0, a3 = 0;
      for (int k = 0; k < T; k += 4) { a0 += xs[k] * h[k]; a1 += xs[k + 1] * h[k + 1]; a2 += xs[k + 2] * h[k + 2]; a3 += xs[k + 3] * h[k + 3]; }
      acc = (a0 + a1) + (a2 + a3);
    } else {
      for (int k = 0; k < T; ++k) { const int j = j0 + k; if (j >= 0 && j < n) acc += x[j] * h[k]; }
    }
    y[i] = acc;
  }
  t.destroy();
  return out;
}

}  // namespace ib
