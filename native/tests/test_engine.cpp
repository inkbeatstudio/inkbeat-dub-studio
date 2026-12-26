#include "ib_test.h"
#include "../dsp/ib_engine.h"

using namespace ib;
extern "C" {
int ib_abi_version(); int ib_fx_param_count();
Engine* ib_engine_create(double, int); void ib_engine_destroy(Engine*);
int ib_engine_buffer_alloc(Engine*, int, int); float* ib_engine_buffer_ptr(Engine*, int, int);
void ib_engine_buffer_free(Engine*, int);
void ib_engine_set_track(Engine*, int, float, float, int, int, int);
int ib_engine_add_clip(Engine*, int, int, double, double, double, float, int, int, int);
void ib_engine_render(Engine*, double, int, float*, float*);
float* ib_engine_fx_params(Engine*, int); void ib_engine_fx_commit(Engine*, int);
void ib_engine_clear_clips(Engine*);
int ib_process_fx(const float*, float*, float*, int, double); void ib_fx_defaults(float*);
int ib_engine_set_automation(Engine*, int, const double*, const float*, int);
int ib_engine_set_pan_automation(Engine*, int, const double*, const float*, int);
void ib_engine_set_sends(Engine*, int, float, float); void ib_engine_set_bus_gain(Engine*, int, float);
}

static const double FS = 48000;

static int ones(Engine* e, int frames, float v = 1.f) {
  int id = ib_engine_buffer_alloc(e, frames, 1);
  float* p = ib_engine_buffer_ptr(e, id, 0);
  for (int i = 0; i < frames; ++i) p[i] = v;
  return id;
}

TEST(abi_basics) {
  CHECK(ib_abi_version() == 6);
  CHECK(ib_fx_param_count() == P_COUNT);
  CHECK(ib_engine_create(10, 128) == nullptr);
}

TEST(clip_is_sample_accurate_across_blocks) {
  Engine* e = ib_engine_create(FS, 128);
  int b = ones(e, 1000);
  ib_engine_set_track(e, 0, 0, 0, 0, 0, 0);
  CHECK(ib_engine_add_clip(e, 0, b, 300, 0, 1000, 0, 0, 0, 0) >= 0);
  std::vector<float> L(2000), R(2000);
  ib_engine_render(e, 0, 2000, L.data(), R.data());
  CHECK(L[299] == 0.f);
  CHECK_NEAR(L[300], 1.0, 1e-5);
  CHECK_NEAR(L[1299], 1.0, 1e-5);
  CHECK(L[1300] == 0.f);
  CHECK_NEAR(R[700], 1.0, 1e-5);
  ib_engine_destroy(e);
}

TEST(src_offset_gain_and_fades) {
  Engine* e = ib_engine_create(FS, 128);
  int id = ib_engine_buffer_alloc(e, 1000, 1);
  float* p = ib_engine_buffer_ptr(e, id, 0);
  for (int i = 0; i < 1000; ++i) p[i] = (float)i / 1000.f;
  ib_engine_set_track(e, 0, -6.0206f, 0, 0, 0, 0);
  ib_engine_add_clip(e, 0, id, 0, 500, 400, 0, 100, 100, 0);
  std::vector<float> L(600), R(600);
  ib_engine_render(e, 0, 600, L.data(), R.data());
  // sample 200: src 700 -> 0.7, no fade, -6.02 dB -> 0.35
  CHECK_NEAR(L[200], 0.35, 1e-3);
  CHECK_NEAR(L[350], 0.5 * 0.85 * 0.5, 2e-3);  // fade-out: toEnd=50 -> 0.5
  CHECK(L[400] == 0.f);
  ib_engine_destroy(e);
}

TEST(mute_solo_pan) {
  Engine* e = ib_engine_create(FS, 128);
  int a = ones(e, 4800, 0.5f), b = ones(e, 4800, 0.25f);
  ib_engine_set_track(e, 0, 0, 0, 0, 0, 0);
  ib_engine_set_track(e, 1, 0, 0, 0, 1, 0);  // solo track 1
  ib_engine_add_clip(e, 0, a, 0, 0, 4800, 0, 0, 0, 0);
  ib_engine_add_clip(e, 1, b, 0, 0, 4800, 0, 0, 0, 0);
  std::vector<float> L(4800), R(4800);
  ib_engine_render(e, 0, 4800, L.data(), R.data());
  CHECK_NEAR(L[2000], 0.25, 1e-4);
  ib_engine_set_track(e, 1, 0, -1, 0, 0, 0);  // unsolo, hard left
  ib_engine_set_track(e, 0, 0, 0, 1, 0, 0);   // mute track 0
  ib_engine_render(e, 4800, 4800 - 1, L.data(), R.data());
  ib_engine_render(e, 0, 4800, L.data(), R.data());
  CHECK_NEAR(L[2000], 0.25 * std::sqrt(2.0), 1e-3);
  CHECK(std::fabs(R[2000]) < 1e-6);
  ib_engine_destroy(e);
}

// Preview == export: output must not depend on block partitioning.
TEST(render_is_partition_invariant_with_fx) {
  const int n = 48000;
  std::vector<float> ref(n), refR(n), got(n), gotR(n);
  for (int pass = 0; pass < 2; ++pass) {
    Engine* e = ib_engine_create(FS, 128);
    int id = ib_engine_buffer_alloc(e, n, 2);
    auto s = ibt::sine(220, 0.6, FS, n); auto nz = ibt::noise(0.1, n, 5);
    float* pl = ib_engine_buffer_ptr(e, id, 0); float* pr = ib_engine_buffer_ptr(e, id, 1);
    for (int i = 0; i < n; ++i) { pl[i] = s[i]; pr[i] = nz[i]; }
    ib_engine_set_track(e, 0, -3, 0.3f, 0, 0, 0);
    ib_engine_add_clip(e, 0, id, 1000, 0, n - 2000, 2, 480, 480, 0);
    float* fx = ib_engine_fx_params(e, 0);
    fx[P_EQ2_ON] = 1; fx[P_EQ2_GAIN] = 5; fx[P_COMP_ON] = 1; fx[P_REV_ON] = 1; fx[P_DLY_ON] = 1; fx[P_GATE_ON] = 1; fx[P_DS_ON] = 1;
    ib_engine_fx_commit(e, 0);
    float* m = ib_engine_fx_params(e, -1); m[P_LIM_ON] = 1; ib_engine_fx_commit(e, -1);
    if (pass == 0) ib_engine_render(e, 0, n, ref.data(), refR.data());
    else {
      std::mt19937 g(9); int pos = 0;
      while (pos < n) { int m2 = 1 + (int)(g() % 700); if (pos + m2 > n) m2 = n - pos; ib_engine_render(e, pos, m2, got.data() + pos, gotR.data() + pos); pos += m2; }
    }
    ib_engine_destroy(e);
  }
  double maxDiff = 0; for (int i = 0; i < n; ++i) maxDiff = std::fmax(maxDiff, std::fmax(std::fabs(ref[i] - got[i]), std::fabs(refR[i] - gotR[i])));
  CHECK(maxDiff < 1e-6);
  CHECK(ibt::peak(ref.data(), 0, n) > 0.05);
}

TEST(master_limiter_bounds_mix) {
  Engine* e = ib_engine_create(FS, 256);
  for (int t = 0; t < 4; ++t) {
    int id = ib_engine_buffer_alloc(e, 48000, 1);
    auto s = ibt::sine(100 + 50 * t, 0.9, FS, 48000);
    float* p = ib_engine_buffer_ptr(e, id, 0); for (int i = 0; i < 48000; ++i) p[i] = s[i];
    ib_engine_set_track(e, t, 0, 0, 0, 0, 0);
    ib_engine_add_clip(e, t, id, 0, 0, 48000, 0, 0, 0, 0);
  }
  float* m = ib_engine_fx_params(e, -1); m[P_LIM_ON] = 1; m[P_LIM_CEIL] = -1; ib_engine_fx_commit(e, -1);
  std::vector<float> L(48000), R(48000);
  ib_engine_render(e, 0, 48000, L.data(), R.data());
  CHECK(ibt::peak(L.data(), 0, 48000) <= std::pow(10, -1 / 20.0) + 1e-6);
  ib_engine_destroy(e);
}

TEST(muted_track_is_silent_from_first_sample) {
  Engine* e = ib_engine_create(FS, 512);
  int a = ones(e, 1000);
  ib_engine_set_track(e, 0, 0, 0, 1, 0, 0);
  ib_engine_add_clip(e, 0, a, 0, 0, 1000, 0, 0, 0, 0);
  std::vector<float> L(1000), R(1000);
  ib_engine_render(e, 0, 1000, L.data(), R.data());
  CHECK(ibt::peak(L.data(), 0, 1000) == 0.0);
  ib_engine_destroy(e);
}

TEST(pan_automation_moves_the_sound_with_constant_power) {
  Engine* e = ib_engine_create(FS, 128);
  const int N = 48000;
  int a = ones(e, N);
  ib_engine_set_track(e, 0, 0, 0, 0, 0, 0);  // static pan centre is overridden by the curve
  ib_engine_add_clip(e, 0, a, 0, 0, N, 0, 0, 0, 0);
  const double pos[3] = {0, 12000, 36000}; const float pan[3] = {-1, -1, 1};
  CHECK(ib_engine_set_pan_automation(e, 0, pos, pan, 3) == 0);
  const double bad[2] = {10, 5}; const float bp[2] = {0, 0};
  CHECK(ib_engine_set_pan_automation(e, 1, bad, bp, 2) == -2);
  std::vector<float> L(N), R(N);
  for (int p = 0; p < N; p += 128) ib_engine_render(e, p, 128, L.data() + p, R.data() + p);
  CHECK_NEAR(L[6000], 1.41421356, 1e-3); CHECK_NEAR(R[6000], 0.0, 1e-3);     // hard left
  CHECK_NEAR(L[24000], 1.0, 0.02); CHECK_NEAR(R[24000], 1.0, 0.02);          // centre: -3 dB law
  CHECK_NEAR(L[47000], 0.0, 1e-3); CHECK_NEAR(R[47000], 1.41421356, 1e-3);   // hard right
  double worst = 0;                                                         // power stays constant
  for (int i = 0; i < N; i += 97) worst = std::fmax(worst, std::fabs(L[i] * L[i] + R[i] * R[i] - 2.0));
  CHECK(worst < 0.02);
  CHECK(ib_engine_set_pan_automation(e, 0, pos, pan, 0) == 0);              // clearing returns to the static pan
  ib_engine_render(e, 0, 128, L.data(), R.data()); ib_engine_render(e, 0, 128, L.data(), R.data());
  CHECK_NEAR(L[100], 1.0, 1e-3); CHECK_NEAR(R[100], 1.0, 1e-3);
  ib_engine_destroy(e);
}

TEST(volume_automation_is_sample_accurate_and_partition_invariant) {
  std::vector<float> ref(3000), refR(3000), got(3000), gotR(3000);
  for (int pass = 0; pass < 2; ++pass) {
    Engine* e = ib_engine_create(FS, 128);
    int a = ones(e, 3000);
    ib_engine_set_track(e, 0, 0, 0, 0, 0, 0);
    ib_engine_add_clip(e, 0, a, 0, 0, 3000, 0, 0, 0, 0);
    const double pos[3] = {0, 1000, 2000}; const float db[3] = {0, -6.0206f, -6.0206f};
    CHECK(ib_engine_set_automation(e, 0, pos, db, 3) == 0);
    const double bad[2] = {10, 5}; const float bdb[2] = {0, 0};
    CHECK(ib_engine_set_automation(e, 1, bad, bdb, 2) == -2);
    if (pass == 0) ib_engine_render(e, 0, 3000, ref.data(), refR.data());
    else for (int p = 0; p < 3000; p += 77) ib_engine_render(e, p, std::min(77, 3000 - p), got.data() + p, gotR.data() + p);
    ib_engine_destroy(e);
  }
  CHECK_NEAR(ref[0], 1.0, 1e-5);
  CHECK_NEAR(ref[500], std::pow(10, -3.0103 / 20), 1e-4);
  CHECK_NEAR(ref[1000], 0.5, 1e-4);
  CHECK_NEAR(ref[2999], 0.5, 1e-4);
  double d = 0; for (int i = 0; i < 3000; ++i) d = std::fmax(d, std::fabs(ref[i] - got[i]));
  CHECK(d < 1e-6);
}

TEST(aux_bus_send_reverb_tail) {
  const int n = 48000;
  std::vector<float> dryL(n), dryR(n), wetL(n), wetR(n), chk(n), chkR(n);
  for (int pass = 0; pass < 3; ++pass) {
    Engine* e = ib_engine_create(FS, 128);
    int a = ib_engine_buffer_alloc(e, 100, 1);
    ib_engine_buffer_ptr(e, a, 0)[0] = 1.f;
    ib_engine_set_track(e, 0, 0, 0, 0, 0, 0);
    ib_engine_add_clip(e, 0, a, 1000, 0, 100, 0, 0, 0, 0);
    float* bf = ib_engine_fx_params(e, -2); bf[P_REV_ON] = 1; bf[P_REV_MIX] = 1; ib_engine_fx_commit(e, -2);
    ib_engine_set_sends(e, 0, pass == 0 ? -120.f : 0.f, -120.f);
    if (pass == 0) ib_engine_render(e, 0, n, dryL.data(), dryR.data());
    else if (pass == 1) ib_engine_render(e, 0, n, wetL.data(), wetR.data());
    else for (int p = 0; p < n; p += 333) ib_engine_render(e, p, std::min(333, n - p), chk.data() + p, chkR.data() + p);
    ib_engine_destroy(e);
  }
  CHECK(ibt::peak(dryL.data(), 2000, n) == 0.0);          // no send: nothing after the impulse
  CHECK(ibt::rms(wetL.data(), 3000, 20000) > 1e-4);        // send: reverb tail on the bus
  CHECK_NEAR(wetL[1000], 1.0 + 0.0, 0.05);                 // dry impulse still present
  double d = 0; for (int i = 0; i < n; ++i) d = std::fmax(d, std::fabs(wetL[i] - chk[i]));
  CHECK(d < 1e-6);
}

TEST(buffer_free_removes_clips) {
  Engine* e = ib_engine_create(FS, 128);
  int a = ones(e, 100);
  ib_engine_set_track(e, 0, 0, 0, 0, 0, 0);
  ib_engine_add_clip(e, 0, a, 0, 0, 100, 0, 0, 0, 0);
  ib_engine_buffer_free(e, a);
  std::vector<float> L(100), R(100);
  ib_engine_render(e, 0, 100, L.data(), R.data());
  CHECK(ibt::peak(L.data(), 0, 100) == 0.0);
  CHECK(ib_engine_add_clip(e, 0, 99999, 0, 0, 10, 0, 0, 0, 0) == -1);
  CHECK(ib_engine_add_clip(e, 0, a, 0, 0, -5, 0, 0, 0, 0) == -1);
  ib_engine_destroy(e);
}

TEST(offline_clip_fx_api) {
  float p[P_COUNT]; ib_fx_defaults(p);
  p[P_HP_ON] = 1; p[P_HP_FREQ] = 200;
  auto L = ibt::sine(30, 0.5, FS, 48000), R = L;
  CHECK(ib_process_fx(p, L.data(), R.data(), 48000, FS) == 0);
  CHECK(ibt::db(ibt::peak(L.data(), 24000, 48000) / 0.5) < -30);
}

TEST(long_timeline_positions_beyond_int32) {
  Engine* e = ib_engine_create(FS, 128);
  int a = ones(e, 256);
  const double start = 3.0e9;  // ~17 hours at 48 kHz, exceeds 2^31 samples
  ib_engine_set_track(e, 0, 0, 0, 0, 0, 0);
  ib_engine_add_clip(e, 0, a, start, 0, 256, 0, 0, 0, 0);
  std::vector<float> L(512), R(512);
  ib_engine_render(e, start - 100, 512, L.data(), R.data());
  CHECK(L[99] == 0.f);
  CHECK_NEAR(L[100], 1.0, 1e-5);
  CHECK(L[356] == 0.f);
  ib_engine_destroy(e);
}

int main() { return ibt::runAll("engine"); }
