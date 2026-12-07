#include "ib_test.h"
#include "../dsp/ib_restore.h"
using namespace ib;
static const double FS = 48000;

static double bandLevel(const std::vector<float>& x, double f, int a, int b) {  // Goertzel-like single-bin RMS
  double re = 0, im = 0;
  for (int i = a; i < b; ++i) { re += x[i] * std::cos(2 * M_PI * f * i / FS); im += x[i] * std::sin(2 * M_PI * f * i / FS); }
  return 2 * std::sqrt(re * re + im * im) / (b - a);
}
static double zeroCrossFreq(const float* x, int a, int b) {
  int zc = 0; for (int i = a + 1; i < b; ++i) if ((x[i - 1] < 0) != (x[i] < 0)) zc++;
  return zc / 2.0 / ((b - a) / FS);
}

TEST(dehum_removes_50hz_harmonics_keeps_voice_band) {
  const int n = 48000 * 2;
  std::vector<float> x(n);
  for (int i = 0; i < n; ++i) { double t = i / FS; x[i] = (float)(0.2 * std::sin(2 * M_PI * 50 * t) + 0.1 * std::sin(2 * M_PI * 150 * t) + 0.3 * std::sin(2 * M_PI * 1030 * t)); }
  const double h50 = bandLevel(x, 50, 48000, n), h150 = bandLevel(x, 150, 48000, n), v = bandLevel(x, 1030, 48000, n);
  CHECK(dehum(x.data(), n, FS, 50, 8, 30) == 8);
  CHECK(ibt::db(bandLevel(x, 50, 48000, n) / h50) < -30);
  CHECK(ibt::db(bandLevel(x, 150, 48000, n) / h150) < -30);
  CHECK_NEAR(ibt::db(bandLevel(x, 1030, 48000, n) / v), 0.0, 0.5);
  CHECK(dehum(x.data(), n, FS, 5, 8, 30) == -1);
}

TEST(declick_repairs_impulses_without_false_positives) {
  const int n = 48000;
  auto clean = ibt::sine(440, 0.3, FS, n);
  auto x = clean;
  CHECK(declick(x.data(), n, 6, 64) == 0);                 // clean sine: nothing detected
  auto nz = ibt::noise(0.05, n, 11);
  for (int i = 0; i < n; ++i) x[i] = clean[i] + nz[i];
  auto noisy = x;
  CHECK(declick(x.data(), n, 8, 64) == 0);                 // white noise: no false clicks at 8x
  x = clean;
  const int pos[6] = {3000, 9000, 15000, 22222, 30000, 41000};
  for (int p : pos) { x[p] += 0.8f; x[p + 1] -= 0.5f; }
  const int found = declick(x.data(), n, 6, 64);
  CHECK(found == 6);
  double err = 0; for (int p : pos) for (int k = -8; k <= 8; ++k) err = std::fmax(err, std::fabs(x[p + k] - clean[p + k]));
  CHECK(err < 0.03);
  (void)noisy;
}

TEST(time_stretch_length_and_pitch_preserved) {
  const int n = 48000;
  auto x = ibt::sine(440, 0.5, FS, n);
  const int m = 60000;  // 1.25x
  std::vector<float> y(m);
  CHECK(timeStretch(x.data(), n, y.data(), m, 1024) == 0);
  CHECK_NEAR(zeroCrossFreq(y.data(), 4000, m - 4000), 440.0, 6.0);
  CHECK(ibt::rms(y.data(), 4000, m - 4000) > 0.3);
  std::vector<float> z(38400);  // 0.8x
  CHECK(timeStretch(x.data(), n, z.data(), 38400, 1024) == 0);
  CHECK_NEAR(zeroCrossFreq(z.data(), 4000, 34400), 440.0, 6.0);
  bool finite = true; for (float v : y) if (!std::isfinite(v)) finite = false;
  CHECK(finite);
}

TEST(pitch_shift_octave_keeps_duration) {
  const int n = 48000;
  auto x = ibt::sine(300, 0.5, FS, n);
  std::vector<float> y(n);
  CHECK(pitchShift(x.data(), n, y.data(), 12, 1024) == 0);
  CHECK_NEAR(zeroCrossFreq(y.data(), 4000, n - 4000), 600.0, 10.0);
  std::vector<float> z(n);
  pitchShift(x.data(), n, z.data(), -12, 1024);
  CHECK_NEAR(zeroCrossFreq(z.data(), 4000, n - 4000), 150.0, 5.0);
}

TEST(spectrogram_peak_bin) {
  auto x = ibt::sine(3000, 0.5, FS, 48000);
  std::vector<float> out(100 * 512);
  const int frames = spectrogram(x.data(), 48000, 1024, 512, out.data(), 100);
  CHECK(frames == 92);
  int best = 0; for (int b = 0; b < 512; ++b) if (out[10 * 512 + b] > out[10 * 512 + best]) best = b;
  CHECK(std::abs(best - 64) <= 1);   // 3000 Hz / (48000/1024) = 64
  CHECK_NEAR(out[10 * 512 + 64], ibt::db(0.5), 1.5);
  CHECK(spectrogram(x.data(), 100, 1024, 512, out.data(), 100) == 0);
}

int main() { return ibt::runAll("restore"); }
