#include "ib_test.h"
#include "../dsp/ib_analysis.h"

using namespace ib;
static const double FS = 48000;

static AnalysisResult run(const std::vector<float>& L, const std::vector<float>* R, double fs = FS) {
  AnalysisResult r; analyze(L.data(), R ? R->data() : nullptr, (int)L.size(), fs, r); return r;
}

// EBU Tech 3341 style: stereo 1 kHz sine at -23 dBFS reads -23.0 LUFS.
TEST(stereo_1k_minus23_reads_minus23_lufs) {
  auto s = ibt::sine(1000, std::pow(10, -23 / 20.0), FS, (int)FS * 20);
  auto r = run(s, &s);
  CHECK_NEAR(r.integratedLufs, -23.0, 0.1);
  CHECK_NEAR(r.peakDb, -23.0, 0.05);
}

TEST(stereo_minus20_at_44100) {
  auto s = ibt::sine(1000, std::pow(10, -20 / 20.0), 44100, 44100 * 15);
  auto r = run(s, &s, 44100);
  CHECK_NEAR(r.integratedLufs, -20.0, 0.1);
}

TEST(silence_is_gated) {
  auto s = ibt::sine(1000, std::pow(10, -23 / 20.0), FS, (int)FS * 10);
  s.resize((size_t)FS * 20, 0.f);
  auto r = run(s, &s);
  CHECK_NEAR(r.integratedLufs, -23.0, 0.15);
  std::vector<float> z((size_t)FS * 5, 0.f);
  auto rz = run(z, &z);
  CHECK(rz.integratedLufs <= -199);
}

// EBU Tech 3342 case 1: 20 s @ -20 dBFS then 20 s @ -30 dBFS -> LRA 10 LU (+/-1).
TEST(loudness_range_two_levels) {
  auto a = ibt::sine(1000, std::pow(10, -20 / 20.0), FS, (int)FS * 20);
  auto b = ibt::sine(1000, std::pow(10, -30 / 20.0), FS, (int)FS * 20);
  a.insert(a.end(), b.begin(), b.end());
  auto r = run(a, &a);
  CHECK_NEAR(r.lra, 10.0, 1.0);
}

TEST(true_peak_detects_intersample_overs) {
  // fs/4 sine with 45 degree phase: samples at +/-0.7071, true peak 1.0
  auto s = ibt::sine(FS / 4, 1.0, FS, 4800, M_PI / 4);
  auto r = run(s, &s);
  CHECK_NEAR(r.peakDb, -3.01, 0.05);
  CHECK(r.truePeakDb > -0.6);
  CHECK(r.truePeakDb < 0.3);
}

TEST(stats_dc_clip_noise_floor) {
  std::vector<float> s((size_t)FS * 4, 0.f);
  auto n = ibt::noise(std::pow(10, -60 / 20.0) * std::sqrt(3.0), (int)FS * 4, 3);  // RMS ~ -60 dBFS
  for (size_t i = 0; i < s.size(); ++i) s[i] = n[i] + 0.01f;
  for (int i = 0; i < 10; ++i) s[(size_t)FS * 2 + i] = 1.0f;
  auto r = run(s, nullptr);
  CHECK_NEAR(r.dcOffset, 0.01, 0.001);
  CHECK(r.clippedSamples >= 10);
  CHECK_NEAR(r.durationSec, 4.0, 1e-3);
  CHECK(r.noiseFloorDb < -35);
}

TEST(peaks_min_max) {
  std::vector<float> x = {0.1f, -0.5f, 0.3f, 0.9f, -0.2f};
  float out[6];
  int k = computePeaks(x.data(), 5, 2, out);
  CHECK(k == 3);
  CHECK_NEAR(out[0], -0.5, 1e-7); CHECK_NEAR(out[1], 0.1, 1e-7);
  CHECK_NEAR(out[2], 0.0, 1e-7); CHECK_NEAR(out[3], 0.9, 1e-7);
  CHECK_NEAR(out[4], -0.2, 1e-7); CHECK_NEAR(out[5], 0.0, 1e-7);
}

int main() { return ibt::runAll("loudness"); }
