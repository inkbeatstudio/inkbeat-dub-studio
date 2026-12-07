#!/usr/bin/env bash
# Build the shared C++ engine to freestanding wasm32 (no Emscripten needed).
# Requires clang >= 15 with the wasm32 target and wasm-ld (LLVM).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/web/public/ib_engine.wasm}"
clang++ --target=wasm32 -std=c++17 -O3 -nostdlib -fno-exceptions -fno-rtti -fno-builtin \
  -fvisibility=hidden -ffast-math -fno-finite-math-only -msimd128 \
  -Wl,--no-entry -Wl,--export-dynamic -Wl,--allow-undefined -Wl,--initial-memory=16777216 \
  -Wl,--max-memory=2147483648 -Wl,--strip-all \
  -I"$ROOT/native/dsp" \
  "$ROOT/native/dsp/ib_capi.cpp" "$ROOT/native/wasm/ib_wasm_runtime.cpp" -o "$OUT"
echo "built $OUT ($(stat -c %s "$OUT") bytes)"
