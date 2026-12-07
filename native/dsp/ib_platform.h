// INKBEAT DUB STUDIO — platform shim for the shared DSP core.
// The same sources build for host (CTest) and for freestanding wasm32 (browser).
// In wasm there is no libc: transcendental math is imported from the JS host
// (Math.sin etc.), sqrt/abs/floor map to native wasm instructions.
#pragma once
#include <stdint.h>
#include <stddef.h>

#if defined(__wasm__)
extern "C" {
__attribute__((import_module("env"), import_name("sin"))) double ib_js_sin(double);
__attribute__((import_module("env"), import_name("cos"))) double ib_js_cos(double);
__attribute__((import_module("env"), import_name("tan"))) double ib_js_tan(double);
__attribute__((import_module("env"), import_name("exp"))) double ib_js_exp(double);
__attribute__((import_module("env"), import_name("log"))) double ib_js_log(double);
__attribute__((import_module("env"), import_name("pow"))) double ib_js_pow(double, double);
void* ib_malloc(size_t n);
void ib_free(void* p);
void* memset(void* d, int c, size_t n);
void* memcpy(void* d, const void* s, size_t n);
void* memmove(void* d, const void* s, size_t n);
}
inline void* operator new(size_t, void* p) noexcept { return p; }
namespace ib {
inline double sin(double x) { return ib_js_sin(x); }
inline double cos(double x) { return ib_js_cos(x); }
inline double tan(double x) { return ib_js_tan(x); }
inline double exp(double x) { return ib_js_exp(x); }
inline double log(double x) { return ib_js_log(x); }
inline double pow(double a, double b) { return ib_js_pow(a, b); }
inline double sqrt(double x) { return __builtin_sqrt(x); }
inline double fabs(double x) { return __builtin_fabs(x); }
inline double floor(double x) { return __builtin_floor(x); }
inline void* alloc(size_t n) { return ib_malloc(n); }
inline void dealloc(void* p) { ib_free(p); }
inline void zero(void* p, size_t n) { memset(p, 0, n); }
inline void copy(void* d, const void* s, size_t n) { memcpy(d, s, n); }
}  // namespace ib
#else
#include <cmath>
#include <new>
#include <cstdlib>
#include <cstring>
namespace ib {
inline double sin(double x) { return std::sin(x); }
inline double cos(double x) { return std::cos(x); }
inline double tan(double x) { return std::tan(x); }
inline double exp(double x) { return std::exp(x); }
inline double log(double x) { return std::log(x); }
inline double pow(double a, double b) { return std::pow(a, b); }
inline double sqrt(double x) { return std::sqrt(x); }
inline double fabs(double x) { return std::fabs(x); }
inline double floor(double x) { return std::floor(x); }
inline void* alloc(size_t n) { return std::calloc(1, n); }
inline void dealloc(void* p) { std::free(p); }
inline void zero(void* p, size_t n) { std::memset(p, 0, n); }
inline void copy(void* d, const void* s, size_t n) { std::memcpy(d, s, n); }
}  // namespace ib
#endif

namespace ib {
constexpr double kPi = 3.14159265358979323846;
inline float dbToLin(float db) { return (float)ib::pow(10.0, db / 20.0); }
inline float linToDb(float lin) { return (float)(20.0 * ib::log((double)lin + 1e-20) / 2.302585092994046); }
inline float clampf(float x, float lo, float hi) { return x < lo ? lo : (x > hi ? hi : x); }
inline int clampi(int x, int lo, int hi) { return x < lo ? lo : (x > hi ? hi : x); }
inline float maxf(float a, float b) { return a > b ? a : b; }
inline float minf(float a, float b) { return a < b ? a : b; }
// Replace NaN/Inf/denormal-ish values to protect downstream state.
inline float sanitize(float x) {
  if (!(x == x)) return 0.0f;                 // NaN
  if (x > 1e6f || x < -1e6f) return 0.0f;     // Inf / runaway
  if (x > -1e-25f && x < 1e-25f) return 0.0f; // flush tiny
  return x;
}
template <typename T>
T* allocArray(size_t n) { return (T*)ib::alloc(sizeof(T) * (n ? n : 1)); }
}  // namespace ib
