# LICENSE_MATRIX
Оновлено 2026-12-07. Перевірено поле `license` у package.json встановлених пакетів.

| Залежність | Версія | Роль | Ліцензія коду | Ваги | Розповсюджується в dist? | Рішення |
|---|---|---|---|---|---|---|
| preact | 10.29.8 | UI runtime | MIT | — | так (у app.js) | Approved; текст ліцензії в THIRD_PARTY_NOTICES.md |
| mp4-muxer | 5.2.2 | MP4 мукс (відеоекспорт) | MIT | — | так (у app.js) | Approved; deprecated upstream (→ mediabunny, MPL-2.0 — потребує рішення) |
| onnxruntime-web | 1.31.1 | рушій ONNX для Silero VAD (wasm 15 МБ у dist/ort) | MIT | — | так | Approved |
| @huggingface/transformers | 4.3.2 | опційний ML-воркер (ASR/MT/ембедінги) | Apache-2.0 | ваги окремо (див. MODEL_LICENSES) | так (dist/ml-worker.js) | Approved (код); залежності onnxruntime-node/sharp не потрапляють у збірку |
| espeak-ng (CLI) | system | генерація тестового мовлення | GPL-3.0 | — | ні (лише вихідні WAV) | Tool only |
| esbuild | 0.28.2 | збірка | MIT | — | ні | Approved (dev) |
| typescript | 5.9.3 | type-check | Apache-2.0 | — | ні | Approved (dev) |
| vitest | 2.1.9 | unit-тести | MIT | — | ні | Approved (dev) |
| fake-indexeddb | 6.2.9 | тести | Apache-2.0 | — | ні | Approved (test) |
| playwright (Python) | 1.63.0 | E2E | Apache-2.0 | — | ні | Approved (test, вже встановлено) |
| LLVM clang/wasm-ld | 18.1.3 | збірка wasm | Apache-2.0 WITH LLVM-exception | — | ні | Approved (toolchain) |
| ffmpeg (CLI) | 6.1.1 | генерація фікстур | LGPL/GPL (збірка дистрибутива) | — | **ні** (лише вихідні файли) | Використано тільки офлайн для тестових медіа |
| Pillow (Python) | 13.0 | генерація PNG-іконок (офлайн) | MIT-CMU (HPND) | — | ні (лише вихідні PNG) | Approved (tool) |
| Electron | 45.6.1 | Windows-оболонка | MIT | npm | так (інсталятор) | Approved |
| electron-builder | 26.18.0 | збирання NSIS-інсталятора (CI) | MIT | npm | ні (інструмент) | Approved (tool) |
| electron-updater | 6.8.11 | сповіщення/оновлення з GitHub Releases | MIT | npm | так | Approved |
| @capacitor/core, /android, /cli | 8.6.3 | Android-оболонка | MIT | npm | так (APK) | Approved |
| @capacitor/filesystem 8.1.6, @capacitor/share 8.0.3 | — | експорт файлів на Android | MIT | npm | так (APK) | Approved |
| mp4box.js | 2.6.0 | розбір MP4/MOV без завантаження файлу (сцени, звук довгих фільмів) | BSD-3-Clause | npm | так | Approved |
| Spleeter 2-stems (ваги) | ONNX (sherpa-onnx export, int8) | фон без голосів, завантаження за згодою | MIT (Deezer; за статтею авторів JOSS 2020) | huggingface.co/csukuangfj | ні (завантажується) | Approved, перевірено в CI |
| sherpa-onnx (експорт моделі) | — | конвертація Spleeter в ONNX | Apache-2.0 | — | ні | Approved |
| Власний C++ DSP/рушій | — | ядро | власний код | — | так (wasm) | Ліцензію продукту обирає власник |

Не використовуються: FFmpeg у застосунку, Emscripten, ML-моделі, сторонні DSP-бібліотеки, шрифти (системні).
