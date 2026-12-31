#!/usr/bin/env bash
# Builds the native speech-recognition engine (whisper.cpp server, MIT) for the desktop app.
# Usage: scripts/build_whisper.sh <os-arch> [extra cmake flags]   e.g. linux-x64, win-x64, mac-arm64, mac-x64
# Result: desktop/native-bin/<os-arch>/whisper/ (whisper-server + its libraries)
set -euo pipefail
TAG_OS_ARCH="$1"; shift || true
VERSION="v1.9.6"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${RUNNER_TEMP:-/tmp}/whisper.cpp-$VERSION"
OUT="$ROOT/desktop/native-bin/$TAG_OS_ARCH/whisper"
[ -d "$SRC" ] || git clone --depth 1 --branch "$VERSION" https://github.com/ggml-org/whisper.cpp.git "$SRC"
BUILD="$SRC/build-$TAG_OS_ARCH"
COMMON=(-DCMAKE_BUILD_TYPE=Release -DWHISPER_BUILD_TESTS=OFF -DWHISPER_SDL2=OFF -DWHISPER_BUILD_EXAMPLES=ON -DGGML_NATIVE=OFF)
case "$TAG_OS_ARCH" in
  mac-*)
    ARCH=$([ "$TAG_OS_ARCH" = mac-arm64 ] && echo arm64 || echo x86_64)
    cmake -S "$SRC" -B "$BUILD" "${COMMON[@]}" -DBUILD_SHARED_LIBS=OFF -DCMAKE_OSX_ARCHITECTURES="$ARCH" -DGGML_METAL_EMBED_LIBRARY=ON "$@" ;;
  linux-*)
    cmake -S "$SRC" -B "$BUILD" "${COMMON[@]}" -DBUILD_SHARED_LIBS=ON -DGGML_BACKEND_DL=ON -DGGML_CPU_ALL_VARIANTS=ON \
      -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON -DCMAKE_INSTALL_RPATH='$ORIGIN' "$@" ;;
  win-*)
    cmake -S "$SRC" -B "$BUILD" "${COMMON[@]}" -DBUILD_SHARED_LIBS=ON -DGGML_BACKEND_DL=ON -DGGML_CPU_ALL_VARIANTS=ON "$@" ;;
esac
cmake --build "$BUILD" --config Release --target whisper-server -j 4
rm -rf "$OUT"; mkdir -p "$OUT"
BIN="$BUILD/bin"; [ -d "$BIN/Release" ] && BIN="$BIN/Release"
cp -a "$BIN"/. "$OUT"/
find "$OUT" -maxdepth 1 -type f \( -name 'whisper-server*' -o -name '*.so*' -o -name '*.dll' -o -name '*.dylib' \) -print
cp "$SRC/LICENSE" "$OUT/LICENSE-whisper.cpp.txt"
echo "native engine ready: $OUT"
