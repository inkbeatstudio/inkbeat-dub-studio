#include "ib_test.h"
#include "../dsp/ib_timestretch.h"
using namespace ib;

static double pitchHz(const std::vector<float>& y, double fs, int a, int b) {
  // zero-crossing rate on a clean tone
  int zc = 0; for (int i = a + 1; i < b; ++i) if ((y[i - 1] < 0) != (y[i] < 0)) ++zc;
  return zc / 2.0 / ((b - a) / fs);
}

TEST(stretch_changes_length_not_pitch) {
  const double fs = 48000; const int n = 48000 * 2;
  std::vector<float> x(n);
  for (int i = 0; i < n; ++i) x[i] = (float)(0.5 * std::sin(2 * M_PI * 200 * i / fs));
  for (double f : {0.87, 1.0, 1.15}) {
    std::vector<float> y(stretchedLength2(n, f) + 16);
    const float* in[1] = { x.data() }; float* out[1] = { y.data() };
    const int m = timeStretchSpeech(in, 1, n, fs, f, out, (int)y.size());
    CHECK(std::abs(m - (int)(n * f)) <= 1);
    CHECK_NEAR(pitchHz(y, fs, 4800, m - 4800), 200.0, 3.0);
    double e = 0; for (int i = 4800; i < m - 4800; ++i) e += y[i] * y[i];
    CHECK_NEAR(ibt::db(std::sqrt(e / (m - 9600)) / (0.5 / std::sqrt(2.0))), 0.0, 1.0);   // level kept
  }
}

TEST(stretch_keeps_stereo_identical_channels_identical) {
  const double fs = 48000; const int n = 48000;
  std::vector<float> a(n), b(n), ya(n * 2), yb(n * 2);
  for (int i = 0; i < n; ++i) a[i] = b[i] = (float)(0.3 * std::sin(2 * M_PI * 150 * i / fs) * std::sin(2 * M_PI * 3 * i / fs));
  const float* in[2] = { a.data(), b.data() }; float* out[2] = { ya.data(), yb.data() };
  const int m = timeStretchSpeech(in, 2, n, fs, 1.1, out, n * 2);
  double d = 0; for (int i = 0; i < m; ++i) d = std::max(d, (double)std::abs(ya[i] - yb[i]));
  CHECK(d < 1e-6);
}

int main() { return ibt::runAll("timestretch"); }
