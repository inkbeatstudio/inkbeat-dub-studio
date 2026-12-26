// INKBEAT DUB STUDIO — versioned C ABI over the shared engine.
// Used by: web (wasm32 via WebAssembly), host tests, future Dart FFI.
#include "ib_engine.h"
#include "ib_restore.h"
#include "ib_resample.h"
#include "ib_timestretch.h"

#define IB_API extern "C" __attribute__((visibility("default"), used))

using namespace ib;

static constexpr int kAbiVersion = 6;  // 6: pan automation

IB_API int ib_abi_version() { return kAbiVersion; }
IB_API int ib_fx_param_count() { return P_COUNT; }
IB_API int ib_analysis_size() { return (int)(sizeof(AnalysisResult) / sizeof(float)); }
IB_API int ib_max_tracks() { return Engine::kMaxTracks; }

#if !defined(__wasm__)
IB_API void* ib_malloc(size_t n) { return std::calloc(1, n ? n : 1); }
IB_API void ib_free(void* p) { std::free(p); }
#endif

IB_API Engine* ib_engine_create(double sampleRate, int maxBlock) {
  if (sampleRate < 8000 || sampleRate > 384000) return nullptr;
  Engine* e = (Engine*)ib::alloc(sizeof(Engine));
  if (!e) return nullptr;
  new (e) Engine();
  e->init(sampleRate, maxBlock);
  return e;
}
IB_API void ib_engine_destroy(Engine* e) { if (!e) return; e->destroy(); ib::dealloc(e); }

// Allocate an engine-owned PCM buffer; returns id. Write samples via the
// pointers from ib_engine_buffer_ptr(e, id, ch).
IB_API int ib_engine_buffer_alloc(Engine* e, int frames, int channels) { return e && frames > 0 ? e->allocBuffer(frames, channels) : -1; }
IB_API float* ib_engine_buffer_ptr(Engine* e, int id, int ch) {
  if (!e || id < 0 || id >= Engine::kMaxBuffers) return nullptr;
  return ch ? e->buffers[id].R : e->buffers[id].L;
}
IB_API int ib_engine_buffer_frames(Engine* e, int id) { return (e && id >= 0 && id < Engine::kMaxBuffers) ? e->buffers[id].frames : 0; }
IB_API void ib_engine_buffer_free(Engine* e, int id) {
  if (!e || id < 0 || id >= Engine::kMaxBuffers) return;
  // Remove clips that reference this buffer first.
  int w = 0;
  for (int i = 0; i < e->clipCount; ++i) if (e->clips[i].buffer != id) e->clips[w++] = e->clips[i];
  e->clipCount = w;
  Engine::freeBuffer(e->buffers[id]);
}

IB_API void ib_engine_clear_clips(Engine* e) {
  if (!e) return;
  e->clipCount = 0;
  for (auto& t : e->tracks) t.active = 0;
}
IB_API void ib_engine_set_track(Engine* e, int track, float gainDb, float pan, int mute, int solo, int phase) {
  if (!e || track < 0 || track >= Engine::kMaxTracks) return;
  Track& t = e->tracks[track];
  t.gain = gainDb <= -96 ? 0.f : dbToLin(clampf(gainDb, -96, 12));
  t.pan = clampf(pan, -1, 1); t.mute = mute; t.solo = solo; t.phase = phase; t.active = 1;
}
IB_API int ib_engine_add_clip(Engine* e, int track, int buffer, double start, double srcOffset, double length,
                              float gainDb, int fadeIn, int fadeOut, int muted) {
  if (!e || length <= 0 || start < 0 || srcOffset < 0) return -1;
  Clip c{track, buffer, start, srcOffset, length, dbToLin(clampf(gainDb, -96, 24)), fadeIn < 0 ? 0 : fadeIn, fadeOut < 0 ? 0 : fadeOut, muted};
  return e->addClip(c);
}
IB_API int ib_engine_set_automation(Engine* e, int track, const double* pos, const float* db, int n) {
  if (!e || track < 0 || track >= Engine::kMaxTracks) return -1;
  return e->tracks[track].setAutomation(pos, db, n) ? 0 : -2;
}
IB_API int ib_engine_set_pan_automation(Engine* e, int track, const double* pos, const float* pan, int n) {
  if (!e || track < 0 || track >= Engine::kMaxTracks) return -1;
  return e->tracks[track].panLane.set(pos, pan, n, -1.f, 1.f) ? 0 : -2;
}
IB_API void ib_engine_set_sends(Engine* e, int track, float aDb, float bDb) {
  if (!e || track < 0 || track >= Engine::kMaxTracks) return;
  Track& t = e->tracks[track];
  t.send[0] = aDb <= -96 ? 0.f : dbToLin(clampf(aDb, -96, 6));
  t.send[1] = bDb <= -96 ? 0.f : dbToLin(clampf(bDb, -96, 6));
}
IB_API void ib_engine_set_bus_gain(Engine* e, int bus, float db) {
  if (!e || bus < 0 || bus >= Engine::kBuses) return;
  e->buses[bus].gain = db <= -96 ? 0.f : dbToLin(clampf(db, -96, 12));
}
// FX target ids: track >= 0, -1 master, -2 bus A, -3 bus B
static FxChain* fxTarget(Engine* e, int track) {
  if (track == -1) return &e->master;
  if (track <= -2 && track >= -1 - Engine::kBuses) return &e->buses[-2 - track].fx;
  if (track >= 0 && track < Engine::kMaxTracks) return &e->tracks[track].fx;
  return nullptr;
}
IB_API float* ib_engine_fx_params(Engine* e, int track) {
  if (!e) return nullptr;
  if (track < -1) { FxChain* c = fxTarget(e, track); return c ? c->params : nullptr; }
  if (track < 0) return e->master.params;
  if (track >= Engine::kMaxTracks) return nullptr;
  return e->tracks[track].fx.params;
}
IB_API void ib_engine_fx_commit(Engine* e, int track) {
  if (!e) return;
  FxChain* c = fxTarget(e, track);
  if (c) c->commit();
}
IB_API void ib_engine_fx_reset(Engine* e) { if (e) e->resetState(); }
IB_API double ib_engine_fx_response_db(Engine* e, int track, double freq) {
  if (!e) return 0;
  const FxChain& c = track < 0 ? e->master : e->tracks[track < Engine::kMaxTracks ? track : 0].fx;
  return c.responseDb(freq);
}
IB_API void ib_engine_set_master_gain(Engine* e, float gainDb) { if (e) e->masterGain = dbToLin(clampf(gainDb, -96, 12)); }
IB_API void ib_engine_render(Engine* e, double pos, int frames, float* outL, float* outR) {
  if (!e || frames <= 0 || !outL || !outR) return;
  e->render(pos, frames, outL, outR);
}
// meters: [track0 peakL, peakR, rms, gr, track1 ...] for kMaxTracks, then master peakL, peakR, rms, gr
IB_API int ib_engine_meters(Engine* e, float* out) {
  if (!e || !out) return 0;
  int k = 0;
  for (auto& t : e->tracks) { out[k++] = t.peakL; out[k++] = t.peakR; out[k++] = t.rms; out[k++] = t.fx.comp.lastGr; }
  out[k++] = e->mPeakL; out[k++] = e->mPeakR; out[k++] = e->mRms; out[k++] = e->master.lim.lastGr;
  for (auto& b : e->buses) { out[k++] = b.peakL; out[k++] = b.peakR; }
  return k;
}

// ---- Stateless offline utilities ----------------------------------------
IB_API void ib_analyze(const float* L, const float* R, int frames, double fs, float* out) {
  AnalysisResult r; analyze(L, R, frames, fs, r); ib::copy(out, &r, sizeof(r));
}
IB_API int ib_peaks(const float* x, int frames, int spp, float* out) { return computePeaks(x, frames, spp, out); }
IB_API int ib_denoise(float* x, int frames, int noiseStart, int noiseLen, float reductionDb, float sensitivity) {
  return spectralDenoise(x, frames, noiseStart, noiseLen, reductionDb, sensitivity);
}
// Process a standalone buffer through an FX parameter block (offline clip FX).
IB_API int ib_process_fx(const float* params, float* L, float* R, int frames, double fs) {
  if (!params || !L || !R || frames <= 0) return -1;
  FxChain* c = (FxChain*)ib::alloc(sizeof(FxChain));
  if (!c) return -2;
  new (c) FxChain();
  c->init(fs);
  ib::copy(c->params, params, sizeof(float) * P_COUNT);
  c->commit();
  int done = 0;
  while (done < frames) { const int m = frames - done < 512 ? frames - done : 512; c->process(L + done, R + done, m); done += m; }
  c->destroy(); ib::dealloc(c);
  return 0;
}
IB_API void ib_fx_defaults(float* p) { fxDefaults(p); }

// ---- Restoration / editing (offline, in place or into y) ------------------
IB_API int ib_dehum(float* x, int n, double fs, double f0, int harmonics, double q) { return dehum(x, n, fs, f0, harmonics, q); }
IB_API int ib_declick(float* x, int n, float threshold, int maxWidth) { return declick(x, n, threshold, maxWidth); }
IB_API int ib_time_stretch(const float* x, int n, float* y, int m, int win) { return timeStretch(x, n, y, m, win); }
IB_API int ib_pitch_shift(const float* x, int n, float* y, double semitones, int win) { return pitchShift(x, n, y, semitones, win); }
IB_API int ib_resample(const float* x, int n, float* y, int m) { resampleCubic(x, n, y, m); return 0; }
/** Time-stretch (pitch preserved) of 1 or 2 planar channels. Returns output length. */
IB_API int ib_stretch_stereo(const float* l, const float* r, int n, double rate, double factor, float* ol, float* orr, int m) {
  const float* in[2] = { l, r ? r : l }; float* out[2] = { ol, orr ? orr : ol };
  return timeStretchSpeech(in, r ? 2 : 1, n, rate, factor, out, m);
}
IB_API int ib_resample_sinc(const float* x, int n, double from, double to, double start, float* y, int m) { return resampleSinc(x, n, from, to, y, m, start); }
IB_API int ib_spectrogram(const float* x, int n, int fftSize, int hop, float* out, int maxFrames) { return spectrogram(x, n, fftSize, hop, out, maxFrames); }
IB_API int ib_match_eq(float* x, int n, const float* ref, int nRef, double fs, float maxDb, float* curveOut) { return matchEq(x, n, ref, nRef, fs, maxDb, curveOut); }
IB_API int ib_dereverb(float* x, int n, double fs, float rt60, float reductionDb) { return dereverb(x, n, fs, rt60, reductionDb); }
