#include "ib_test.h"
#include "../dsp/ib_engine.h"

using namespace ib;
static const double FS = 48000;

// Measure steady-state gain (dB) of a mono biquad at frequency f.
static double measureBiquad(const BiquadCoefs& c, double f) {
  Biquad b; b.c = c;
  auto x = ibt::sine(f, 0.5, FS, 48000);
  for (auto& s : x) s = b.tick(0, s);
  return ibt::db(ibt::rms(x.data(), 24000, 48000) / (0.5 / std::sqrt(2.0)));
}

TEST(peak_eq_boost_matches_design) {
  auto c = designBiquad(kPeak, FS, 1000, 6, 1.0);
  CHECK_NEAR(measureBiquad(c, 1000), 6.0, 0.1);
  CHECK_NEAR(measureBiquad(c, 100), 0.0, 0.3);
  CHECK_NEAR(measureBiquad(c, 12000), 0.0, 0.3);
  CHECK_NEAR(biquadMagDb(c, FS, 1000), 6.0, 0.01);
  CHECK_NEAR(biquadMagDb(c, FS, 2500), measureBiquad(c, 2500), 0.1);
}

TEST(highpass_attenuates_low_frequencies) {
  auto c = designBiquad(kHighPass, FS, 80, 0, 0.707);
  CHECK(measureBiquad(c, 20) < -20.0);
  CHECK_NEAR(measureBiquad(c, 80), -3.0, 0.2);
  CHECK_NEAR(measureBiquad(c, 1000), 0.0, 0.1);
}

TEST(lowpass_and_shelves) {
  CHECK(measureBiquad(designBiquad(kLowPass, FS, 2000, 0, 0.707), 8000) < -20.0);
  CHECK_NEAR(measureBiquad(designBiquad(kLowShelf, FS, 200, -6, 0.707), 40), -6.0, 0.5);
  CHECK_NEAR(measureBiquad(designBiquad(kHighShelf, FS, 4000, 4, 0.707), 16000), 4.0, 0.5);
  CHECK(measureBiquad(designBiquad(kNotch, FS, 50, 0, 5), 50) < -30.0);
}

static FxChain* makeChain() { auto* c = new FxChain(); c->init(FS); return c; }

TEST(silence_in_silence_out_full_chain) {
  FxChain* c = makeChain();
  float* p = c->params;
  p[P_HP_ON] = p[P_LP_ON] = p[P_EQ1_ON] = p[P_EQ2_ON] = p[P_EQ3_ON] = p[P_EQ4_ON] = 1;
  p[P_GATE_ON] = p[P_DS_ON] = p[P_COMP_ON] = p[P_SAT_ON] = p[P_DLY_ON] = p[P_REV_ON] = p[P_LIM_ON] = 1;
  p[P_EQ2_GAIN] = 12;
  c->commit();
  std::vector<float> L(9600, 0.f), R(9600, 0.f);
  c->process(L.data(), R.data(), 9600);
  CHECK(ibt::peak(L.data(), 0, 9600) == 0.0);
  CHECK(ibt::peak(R.data(), 0, 9600) == 0.0);
  c->destroy(); delete c;
}

TEST(nan_input_is_contained) {
  FxChain* c = makeChain();
  float* p = c->params;
  p[P_EQ1_ON] = p[P_COMP_ON] = p[P_REV_ON] = p[P_DLY_ON] = p[P_LIM_ON] = 1;
  c->commit();
  std::vector<float> L(512, NAN), R(512, INFINITY);
  c->process(L.data(), R.data(), 512);
  auto s = ibt::sine(440, 0.3, FS, 4800);
  std::vector<float> R2 = s;
  c->process(s.data(), R2.data(), 4800);
  bool finite = true;
  for (int i = 0; i < 4800; ++i) if (!std::isfinite(s[i]) || !std::isfinite(R2[i])) finite = false;
  CHECK(finite);
  CHECK(ibt::peak(s.data(), 2400, 4800) > 0.05);
  c->destroy(); delete c;
}

TEST(compressor_static_curve) {
  Compressor k; k.init(FS); k.threshold = -18; k.ratio = 4; k.knee = 0; k.makeup = 0; k.setTimes(1, 50);
  auto L = ibt::sine(1000, std::pow(10, -6 / 20.0), FS, 48000);
  auto R = L;
  k.process(L.data(), R.data(), 48000);
  // Peak input -6 dBFS -> expected -18 + 12/4 = -15 dBFS (detector is peak-based).
  CHECK_NEAR(ibt::db(ibt::peak(L.data(), 40000, 48000)), -15.0, 0.6);
  CHECK_NEAR(k.staticGain(-6), -9.0, 1e-4);
  CHECK_NEAR(k.staticGain(-30), 0.0, 1e-6);
}

TEST(limiter_never_exceeds_ceiling) {
  Limiter l; l.init(FS); l.ceilingDb = -1;
  auto L = ibt::sine(997, 2.0, FS, 48000); auto R = ibt::sine(331, 1.5, FS, 48000);
  l.process(L.data(), R.data(), 48000);
  const double c = std::pow(10, -1 / 20.0);
  CHECK(ibt::peak(L.data(), 0, 48000) <= c + 1e-6);
  CHECK(ibt::peak(R.data(), 0, 48000) <= c + 1e-6);
  CHECK(ibt::peak(L.data(), 24000, 48000) > c * 0.9);  // not over-limiting
  CHECK(l.latency() == 72);
  l.destroy();
}

TEST(gate_attenuates_below_threshold) {
  Gate g; g.init(FS); g.threshold = -50; g.rangeDb = -40; g.setTimes(1, 20, 0);
  auto L = ibt::noise(std::pow(10, -70 / 20.0), 48000), R = L;
  const double before = ibt::rms(L.data(), 24000, 48000);
  g.process(L.data(), R.data(), 48000);
  CHECK_NEAR(ibt::db(ibt::rms(L.data(), 24000, 48000) / before), -40.0, 1.0);
  auto L2 = ibt::sine(500, 0.5, FS, 48000), R2 = L2;
  Gate g2; g2.init(FS); g2.threshold = -50; g2.rangeDb = -40;
  g2.process(L2.data(), R2.data(), 48000);
  CHECK_NEAR(ibt::peak(L2.data(), 24000, 48000), 0.5, 0.01);
}

TEST(deesser_targets_sibilance_band) {
  DeEsser d; d.init(FS); d.freq = 7000; d.threshold = -30; d.ratio = 6; d.update();
  auto hi = ibt::sine(7000, 0.3, FS, 48000), hiR = hi;
  d.process(hi.data(), hiR.data(), 48000);
  DeEsser d2; d2.init(FS); d2.freq = 7000; d2.threshold = -30; d2.ratio = 6; d2.update();
  auto lo = ibt::sine(300, 0.3, FS, 48000), loR = lo;
  d2.process(lo.data(), loR.data(), 48000);
  CHECK(ibt::db(ibt::peak(hi.data(), 24000, 48000) / 0.3) < -6.0);
  CHECK(ibt::db(ibt::peak(lo.data(), 24000, 48000) / 0.3) > -1.0);
}

TEST(delay_echo_position) {
  Delay d; d.init(FS); d.ensure(); d.timeMs = 100; d.feedback = 0; d.mix = 1;
  std::vector<float> L(10000, 0.f), R(10000, 0.f); L[0] = R[0] = 1;
  d.process(L.data(), R.data(), 10000);
  CHECK_NEAR(L[4800], 1.0, 1e-6);
  CHECK(std::fabs(L[4799]) < 1e-9 && std::fabs(L[0]) < 1e-9);
  d.destroy();
}

TEST(reverb_tail_decays_and_is_finite) {
  Reverb r; r.init(FS); r.ensure(); r.mix = 1; r.size = 0.5f;
  const int n = 48000 * 3;
  std::vector<float> L(n, 0.f), R(n, 0.f); L[0] = R[0] = 1;
  r.process(L.data(), R.data(), n);
  const double early = ibt::rms(L.data(), 2400, 24000), late = ibt::rms(L.data(), n - 24000, n);
  CHECK(early > 1e-4);
  CHECK(late < early * 0.05);
  bool finite = true; for (float v : L) if (!std::isfinite(v)) finite = false;
  CHECK(finite);
  // Decorrelated stereo
  double diff = 0; for (int i = 0; i < 24000; ++i) diff += std::fabs(L[i] - R[i]);
  CHECK(diff > 1e-3);
  r.destroy();
}

TEST(fft_roundtrip_and_bin) {
  const int N = 1024;
  std::vector<float> re(N), im(N, 0.f), orig(N);
  for (int i = 0; i < N; ++i) orig[i] = re[i] = (float)std::sin(2 * M_PI * 64 * i / N);
  fft(re.data(), im.data(), N, false);
  int best = 0; double bm = 0;
  for (int b = 0; b < N / 2; ++b) { double m = std::hypot(re[b], im[b]); if (m > bm) { bm = m; best = b; } }
  CHECK(best == 64);
  CHECK_NEAR(bm, N / 2.0, 0.01 * N);
  fft(re.data(), im.data(), N, true);
  double err = 0; for (int i = 0; i < N; ++i) err = std::fmax(err, std::fabs(re[i] - orig[i]));
  CHECK(err < 1e-4);
}

TEST(spectral_denoise_reduces_noise_keeps_tone) {
  const int n = 48000 * 3;
  auto x = ibt::noise(0.02, n, 7);
  auto tone = ibt::sine(440, 0.3, FS, n);
  // first second: noise only; then noise + tone
  for (int i = 48000; i < n; ++i) x[i] += tone[i];
  const double noiseBefore = ibt::rms(x.data(), 4800, 43200);
  int rc = spectralDenoise(x.data(), n, 0, 48000, 24, 1.5f);
  CHECK(rc == 0);
  const double noiseAfter = ibt::rms(x.data(), 4800, 43200);
  CHECK(ibt::db(noiseAfter / noiseBefore) < -12.0);
  // tone retained: correlate with clean tone
  double dot = 0, e1 = 0, e2 = 0;
  for (int i = 60000; i < n - 4800; ++i) { dot += x[i] * tone[i]; e1 += x[i] * x[i]; e2 += tone[i] * tone[i]; }
  CHECK(dot / std::sqrt(e1 * e2) > 0.98);
  CHECK_NEAR(ibt::db(std::sqrt(e1 / e2)), 0.0, 1.5);
  CHECK(spectralDenoise(x.data(), 1000, 0, 500, 12, 1) < 0);  // too short -> error, no crash
}

TEST(saturation_is_bounded) {
  Saturation s; s.drive = 24; s.mix = 1;
  auto L = ibt::sine(200, 1.0, FS, 4800), R = L;
  s.process(L.data(), R.data(), 4800);
  CHECK(ibt::peak(L.data(), 0, 4800) <= 1.0001);
}

TEST(fx_bypass_is_bit_exact) {
  FxChain* c = makeChain();
  c->params[P_EQ2_ON] = 1; c->params[P_EQ2_GAIN] = 9; c->params[P_BYPASS] = 1; c->commit();
  auto L = ibt::sine(1000, 0.4, FS, 4800), R = L, L0 = L;
  c->process(L.data(), R.data(), 4800);
  bool same = true; for (int i = 0; i < 4800; ++i) if (L[i] != L0[i]) same = false;
  CHECK(same);
  c->destroy(); delete c;
}

TEST(params_are_clamped) {
  FxChain* c = makeChain();
  c->params[P_COMP_RATIO] = 1e9f; c->params[P_EQ1_FREQ] = -5; c->params[P_HP_FREQ] = NAN; c->commit();
  CHECK(c->params[P_COMP_RATIO] <= 30);
  CHECK(c->params[P_EQ1_FREQ] >= 20);
  CHECK(c->params[P_HP_FREQ] >= 20);
  c->destroy(); delete c;
}

int main() { return ibt::runAll("dsp"); }
