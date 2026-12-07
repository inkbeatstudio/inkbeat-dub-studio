// Minimal self-contained test harness (no external deps).
#pragma once
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <vector>
#include <random>

namespace ibt {
struct Case { const char* name; void (*fn)(); };
inline std::vector<Case>& registry() { static std::vector<Case> r; return r; }
inline int& failures() { static int f = 0; return f; }
struct Reg { Reg(const char* n, void (*f)()) { registry().push_back({n, f}); } };

inline int runAll(const char* suite) {
  int failedCases = 0;
  for (auto& c : registry()) {
    const int before = failures();
    c.fn();
    const bool ok = failures() == before;
    if (!ok) failedCases++;
    std::printf("[%s] %s :: %s\n", ok ? "PASS" : "FAIL", suite, c.name);
  }
  std::printf("%s: %zu cases, %d failed\n", suite, registry().size(), failedCases);
  return failedCases ? 1 : 0;
}

inline std::vector<float> sine(double freq, double amp, double fs, int n, double phase = 0) {
  std::vector<float> v(n);
  for (int i = 0; i < n; ++i) v[i] = (float)(amp * std::sin(2 * M_PI * freq * i / fs + phase));
  return v;
}
inline std::vector<float> noise(double amp, int n, unsigned seed = 1) {
  std::mt19937 g(seed); std::uniform_real_distribution<float> d(-1, 1);
  std::vector<float> v(n); for (auto& x : v) x = (float)(amp * d(g)); return v;
}
inline double peak(const float* x, int a, int b) { double p = 0; for (int i = a; i < b; ++i) p = std::fmax(p, std::fabs(x[i])); return p; }
inline double rms(const float* x, int a, int b) { double s = 0; for (int i = a; i < b; ++i) s += (double)x[i] * x[i]; return std::sqrt(s / (b - a)); }
inline double db(double lin) { return 20 * std::log10(lin + 1e-30); }
}  // namespace ibt

#define TEST(name) static void name(); static ibt::Reg reg_##name(#name, name); static void name()
#define CHECK(cond) do { if (!(cond)) { std::printf("  check failed: %s (%s:%d)\n", #cond, __FILE__, __LINE__); ibt::failures()++; } } while (0)
#define CHECK_NEAR(a, b, tol) do { double _a = (a), _b = (b); if (!(std::fabs(_a - _b) <= (tol))) { std::printf("  check failed: %s=%.6f vs %s=%.6f tol %.6f (%s:%d)\n", #a, _a, #b, _b, (double)(tol), __FILE__, __LINE__); ibt::failures()++; } } while (0)
