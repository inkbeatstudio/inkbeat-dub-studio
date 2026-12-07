# STATUS

Оновлено: 2026-12-07 (сесія 1, фінал). Статуси: **Implemented+Tested** / **Implemented** (без автотесту) / **Partial** / **Blocked** / **Deferred** / **Not started**.
Докази — команди й звіти в `planning/TEST_REPORT.md`, `tests/logs/run_tests.log`, `tests/e2e/out/report.json`, знімки `docs/previews/`.

## Як запустити (Windows, без телефона)
1. Розпакувати архів у будь-яку папку (бажано на диску D:).
2. Двічі клікнути `START_PREVIEW.bat` → відкриється `http://127.0.0.1:8765/` (або наступний вільний порт; фактична адреса в `.preview\url.txt`).
3. `STOP_PREVIEW.bat` — зупиняє лише власний сервер.
Потрібні лише Windows PowerShell 5.1+ (є у Windows 10) і Chrome/Edge. Node.js потрібен тільки для перезбирання (`BUILD_WEB.bat`) і тестів.

> ⚠️ BAT/PS1-скрипти **не виконувались на Windows** у цій сесії (середовище розробки — Linux; завантаження PowerShell заблоковане політикою). Логіка сервера продубльована в `scripts/serve.mjs`, який протестовано (E2E). Перший запуск на Windows = перша перевірка скриптів.

## Архітектурне рішення сесії
Flutter SDK недоступний у середовищі розробки (storage.googleapis.com і pub.dev заблоковані проксі) → Workbench реалізовано як TypeScript/Preact-застосунок + **спільний C++17 рушій**, що компілюється і в host-тести (CTest), і в `wasm32` (clang, без Emscripten). Див. `planning/DECISIONS.md` D-001. **Потребує підтвердження власника:** чи лишається Flutter цільовим мобільним UI, чи переходимо на web-UI + нативну оболонку.

## Стан за модулями
| ID | Модуль | Статус | Доказ |
|---|---|---|---|
| P0-01 | Інвентаризація, ліцензії | Implemented | TEST_REPORT §Environment, LICENSE_MATRIX |
| P0-02 | Браузерний preview (phone/tablet/desktop, теми, мови) | Implemented+Tested | E2E «visual: …» ×5, docs/previews/06–10 |
| P0-03 | Збереження проєкту (ревізії, атомарність, міграції, відновлення) | Implemented+Tested | vitest storage.test.ts, model_edit.test.ts (migration v1→v3); E2E reload |
| P0-04 | Імпорт/відтворення медіа | Implemented+Tested (time-based seek) | E2E import MP4+SRT; VFR/PTS — Partial |
| P0-05 | Аудіорушій (host DSP tests, браузерний запис/відтворення) | Implemented+Tested (host+web); Android — Blocked | CTest 35 кейсів (C ABI v4); E2E record/playback |
| P0-06 | ADR репліки/дублі (stable IDs, кілька дублів, оригінали незмінні) | Implemented+Tested | model_edit.test.ts takes; E2E |
| P0-07 | Синхронізація (вимірювання дрейфу, ручний offset, калібрування) | Implemented; калібрування не тестоване автоматично | SyncPanel; дрейф у headless Chrome: середній ≈21 мс, макс ≈53 мс (див. TEST_REPORT) |
| P0-08 | WAV експорт | Implemented+Tested | E2E: 768000 кадрів = 16 с × 48 кГц, 24-bit, stereo |
| P0-09 | Відновлення після краху запису | Implemented+Tested | storage.test.ts journal; E2E crash-recovery |
| P0-10 | Таймлайн/мікшер (move/trim/split/gain/mute/solo/undo) | Implemented+Tested (domain), UI — Implemented | model_edit.test.ts; engine tests mute/solo/pan |
| P0-11 | EQ/компресор (вимірюваний відгук, bypass, A/B) | Implemented+Tested | test_dsp (EQ ±0.1 дБ, compressor curve, bypass bit-exact) |
| P0-12 | SRT import/edit/export | Implemented+Tested | formats.test.ts; E2E SRT |
| P0-13 | Відеоекспорт (mux) | Implemented+Tested (Partial) | E2E: MP4 H.264+Opus (у Linux Chrome немає AAC-енкодера), 16.02 с, ffprobe 2 потоки, ffmpeg-декодування без помилок, вшиті субтитри (docs/previews/04c). Покадрове перекодування — повільно для довгих відео |
| P0-14 | Web workbench E2E | Implemented+Tested | tests/e2e/test_workbench.py 21/21 |
| P0-15 | Host QA (CTest, browser E2E, screenshots) | Implemented; Android compile — Blocked | RUN_TESTS.sh |
| P0-16 | Лаунчер | Implemented, **не перевірено на Windows** | START_PREVIEW.bat/.ps1, STOP_PREVIEW, serve.ps1 |
| P0-17 | Capability report | Implemented | вкладка «Моделі» (матриця REAL/PARTIAL/NATIVE/DEMO/UNAVAILABLE) |

### Фази ROADMAP
- **Фаза 2–3 (рушій, ADR):** спільний C++ мікшер (24 треки, кліпи, fades, gain/pan/mute/solo/phase, метеринг), транспорт-годинник у AudioWorklet, запис сирого PCM, пре-рол/біпи/відлік/автостоп, loop, комп дублів, рейтинги, затвердження, ритмо-стрічка — **Implemented**.
- **Фаза 4 (DSP):** HP/LP, 4×параметричний EQ, гейт, деесер, компресор, сатурація, delay, reverb, лімітер (look-ahead), DC, спектральне шумоочищення, BS.1770 LUFS/LRA/true-peak, 18 пресетів, A/B з вирівнюванням гучності — **Implemented+Tested**. Дереверб, деклік, pitch/stretch — Not started.
- **Фаза 5 (ASR, субтитри):** SRT/VTT/ASS, редагування, перевірки CPS/накладань — Implemented+Tested. ASR/модель-менеджер — **Blocked** (моделі недоступні для завантаження; ліцензії не затверджені). Енергетичний VAD → пропозиції реплік — Implemented+Tested (Partial за якістю).
- **Додатково в сесії:** автоматизація гучності в C++ (семпл-точна, тест), авто-дакінг оригіналу/музики під дублями, вирівнювання дубля за початком мовлення, імпорт повернутого пакета актора, сторінка звіту `report.html`, MP4-експорт.
- **Фаза 6 (QC, макроси):** QC — Implemented+Tested; Action Builder/макроси — Not started.
- **Фаза 7 (переклад, сепарація):** ручний процес Original→Translation→Adapted→Approved — Implemented; MT/сепарація/діаризація — Deferred.
- **Фаза 8 (стеми, BWF, RPP, пакети):** стеми, BWF bext TimeReference, RPP-пакет (не відкривався в REAPER), архів проєкту, пакет актора — Implemented(+Tested, крім REAPER).
- **Фаза 9–10:** TTS/AUv3/спектральний редактор/companion — Deferred. Фізична валідація — Deferred до появи обладнання.

## Точка продовження (наступні ID)
1. Перевірити `START_PREVIEW.bat` на Windows 10 (8 GB) і зафіксувати результат.
2. P0-13+: копіювання відеопотоку без перекодування (потрібен демуксер), MOV/MKV, міграція з застарілого mp4-muxer на mediabunny після рішення щодо MPL-2.0.
3. PTS-точний seek: демуксер для отримання реальних timestamp кадрів (VFR).
4. Ручне редагування точок автоматизації, pan/send-автоматизація, режими write/touch/latch (гучнісна автоматизація + авто-дакінг уже є).
5. Sends/buses, sidechain ducking (музика під діалог).
6. Flutter/Android: після рішення власника — NDK/Oboe-збірка `native/` + FFI (C ABI v3 готовий).
7. ASR: whisper.cpp → wasm або localhost-worker після згоди на завантаження моделі й перевірки ліцензії/SHA256.
