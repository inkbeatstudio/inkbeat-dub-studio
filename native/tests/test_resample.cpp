#include "ib_test.h"
#include "../dsp/ib_resample.h"
#include <chrono>
using namespace ib;

static double tone(const std::vector<float>& y, double f, double fs, int a, int b) {
  double re = 0, im = 0;
  for (int i = a; i < b; ++i) { re += y[i] * std::cos(2 * M_PI * f * i / fs); im += y[i] * std::sin(2 * M_PI * f * i / fs); }
  return 2 * std::sqrt(re * re + im * im) / (b - a);
}

TEST(resample_48k_to_16k_keeps_speech_band_and_rejects_aliases) {
  const int n = 48000 * 2;
  std::vector<float> x(n), y(n / 3 + 8);
  for (int i = 0; i < n; ++i) { double t = i / 48000.0; x[i] = (float)(0.5 * std::sin(2 * M_PI * 1000 * t) + 0.5 * std::sin(2 * M_PI * 12000 * t)); }
  const int m = resampleSinc(x.data(), n, 48000, 16000, y.data(), (int)y.size());
  CHECK(m == n / 3);
  CHECK_NEAR(ibt::db(tone(y, 1000, 16000, 1000, m - 1000) / 0.5), 0.0, 0.2);
  // 12 kHz would fold to 4 kHz without the anti-alias filter
  CHECK(ibt::db(tone(y, 4000, 16000, 1000, m - 1000) / 0.5) < -60);
}

TEST(resample_44k1_to_16k_fractional_ratio) {
  const int n = 44100 * 2;
  std::vector<float> x(n), y(32000 + 8);
  for (int i = 0; i < n; ++i) x[i] = (float)(0.4 * std::sin(2 * M_PI * 440 * i / 44100.0));
  const int m = resampleSinc(x.data(), n, 44100, 16000, y.data(), (int)y.size());
  CHECK(std::abs(m - 32000) <= 1);
  double err = 0;
  for (int i = 200; i < m - 200; ++i) err = std::max(err, (double)std::abs(y[i] - 0.4f * (float)std::sin(2 * M_PI * 440 * i / 16000.0)));
  CHECK(err < 0.003);
}

TEST(resample_ten_minutes_is_fast) {
  const int n = 48000 * 600;
  std::vector<float> x(n), y(n / 3 + 8);
  for (int i = 0; i < n; ++i) x[i] = (float)std::sin(i * 0.01);
  auto t0 = std::chrono::steady_clock::now();
  resampleSinc(x.data(), n, 48000, 16000, y.data(), (int)y.size());
  const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
  std::printf("  10 min 48k->16k: %.0f ms\n", ms);
  CHECK(ms < 3000);
}
TEST(resample_in_chunks_matches_single_pass) {
  const int n = 44100 * 3;
  std::vector<float> x(n);
  std::mt19937 rng(7); std::normal_distribution<float> nd(0, 0.2f);
  for (auto& v : x) v = nd(rng);
  const double ratio = 44100.0 / 16000.0;
  const int total = (int)(n / ratio);
  std::vector<float> whole(total + 4), parts(total + 4);
  resampleSinc(x.data(), n, 44100, 16000, whole.data(), total);
  const int CH = 7001;
  for (int o0 = 0; o0 < total; o0 += CH) {
    const int o1 = std::min(total, o0 + CH);
    const int in0 = std::max(0, (int)std::floor(o0 * ratio) - 64), in1 = std::min(n, (int)std::ceil(o1 * ratio) + 64);
    resampleSinc(x.data() + in0, in1 - in0, 44100, 16000, parts.data() + o0, o1 - o0, o0 * ratio - in0);
  }
  double err = 0; int at = -1; for (int i = 0; i < total; ++i) { double e = std::abs(whole[i] - parts[i]); if (e > err) { err = e; at = i; } }
  std::printf("  worst at %d of %d\n", at, total);
  std::printf("  chunk max err %.3g\n", err);
  CHECK(err < 1e-6);
}

int main() { return ibt::runAll("resample"); }
