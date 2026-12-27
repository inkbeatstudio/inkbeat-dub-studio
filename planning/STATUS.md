# STATUS

Оновлено: 2026-12-07 (сесія 2). Статуси: **Implemented+Tested** / **Implemented** (без автотесту) / **Partial** / **Blocked** / **Deferred** / **Not started**.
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
| P0-05 | Аудіорушій (host DSP tests, браузерний запис/відтворення) | Implemented+Tested (host+web); Android — Blocked | CTest 42 кейси у 4 наборах (C ABI v5); E2E record/playback |
| P0-06 | ADR репліки/дублі (stable IDs, кілька дублів, оригінали незмінні) | Implemented+Tested | model_edit.test.ts takes; E2E |
| P0-07 | Синхронізація (вимірювання дрейфу, ручний offset, калібрування) | Implemented; калібрування не тестоване автоматично | SyncPanel; дрейф у headless Chrome: середній ≈21 мс, макс ≈53 мс (див. TEST_REPORT) |
| P0-08 | WAV експорт | Implemented+Tested | E2E: 768000 кадрів = 16 с × 48 кГц, 24-bit, stereo |
| P0-09 | Відновлення після краху запису | Implemented+Tested | storage.test.ts journal; E2E crash-recovery |
| P0-10 | Таймлайн/мікшер (move/trim/split/gain/mute/solo/undo) | Implemented+Tested (domain), UI — Implemented | model_edit.test.ts; engine tests mute/solo/pan |
| P0-11 | EQ/компресор (вимірюваний відгук, bypass, A/B) | Implemented+Tested | test_dsp (EQ ±0.1 дБ, compressor curve, bypass bit-exact) |
| P0-12 | SRT import/edit/export | Implemented+Tested | formats.test.ts; E2E SRT |
| P0-13 | Відеоекспорт (mux) | Implemented+Tested (Partial) | E2E: MP4 H.264+Opus (у Linux Chrome немає AAC-енкодера), 16.02 с, ffprobe 2 потоки, ffmpeg-декодування без помилок, вшиті субтитри (docs/previews/04c). Покадрове перекодування — повільно для довгих відео |
| P0-14 | Web workbench E2E | Implemented+Tested | tests/e2e/test_workbench.py 26/26 |
| P0-15 | Host QA (CTest, browser E2E, screenshots) | Implemented; Android compile — Blocked | RUN_TESTS.sh |
| P0-16 | Лаунчер | Implemented+Tested on Windows (користувач, 2026-12-07; після виправлення шляхів) | START_PREVIEW.bat/.ps1, STOP_PREVIEW, serve.ps1 |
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

## Сесія 2 — додано
| Функція | Статус | Доказ |
|---|---|---|
| Реставрація: дехам 50/60 Гц, деклік, WSOLA time-stretch, pitch shift, «підігнати дубль під репліку», спектрограма | Implemented+Tested | test_restore (5), wasm.test.ts |
| Aux-шини A/B (реверб/затримка) з post-fader посилами, FX на шинах | Implemented+Tested | test_engine aux_bus_send_reverb_tail, wasm.test.ts; E2E «2 aux buses» |
| Схема проєкту v4 (шини, посили) з міграцією v3→v4 | Implemented+Tested | wasm.test.ts migration |
| Таймлайн: ручні точки автоматизації, slip (Shift+drag), ripple delete (Shift+Delete) | Implemented+Tested (domain), UI Implemented | model_edit.test.ts |
| Action Builder (декларативні макроси, план-прогін, один крок undo, 4 вбудовані) | Implemented+Tested | macros.test.ts; E2E macro |
| PWA: маніфест, іконки, service worker (офлайн-оболонка) | Implemented+Tested (desktop Chrome) | E2E «service worker active» |
| Глосарій + QC-перевірка термінології | Implemented+Tested | library.test.ts |
| Медіатека: використання, походження, безпечне очищення оброблених копій, перепідключення за SHA-256/ім'ям | Implemented+Tested (domain), E2E список | library.test.ts; E2E |
| Вирівнювання міксу до цільової гучності (+ лімітер за потреби) | Implemented+Tested | E2E: −11.8 → −23.0 LUFS |
| Список перезаписів (CSV) | Implemented+Tested | library.test.ts |
| Match EQ за оригіналом, дереверберація (+ кроки макросів, макрос «Підігнати дублі під оригінал») | Implemented+Tested | test_restore (7 кейсів), wasm.test.ts |

## Сесія 3 — автоматизація дубляжу (гілка feature/auto-dub-pipeline)
| Функція | Статус | Доказ |
|---|---|---|
| Автопідготовка після імпорту відео: ділянки мовлення → репліки (або вирівнювання субтитрів при розбіжності > 120 мс), групування голосів → персонажі «Speaker N» і треки, зміни сцен → маркери, гучність/шум оригіналу | Implemented+Tested (евристики, без ML) | autoanalysis.test.ts (6); E2E: 4 ділянки, 2 голоси, 2 сцени (еталон ffmpeg: 6 с і 11 с) |
| Автообробка кожного нового дубля: деклік, шумоочищення за записаним пре-ролом (лише якщо шумно), вирівнювання початку мовлення, Match EQ (опц.), нормалізація, приглушення Оригіналу | Implemented+Tested | E2E «auto-processed copies» |
| Вкладка «Аналіз»: огляд (мовлення за голосами, репліки, сцени), звіт, налаштування автообробки, перевірка довжини перекладу | Implemented | docs/previews/00_analysis_autoprep.png |
| Ліміт ліпсинку для кожної репліки (символи/с, паритет складів) у «Сценарії» | Implemented+Tested | autoanalysis.test.ts |

## Сесія 3b — легкий ML і контроль навантаження
| Функція | Статус | Доказ |
|---|---|---|
| Silero VAD v5 (вбудована модель 2.3 МБ, onnxruntime-web, 1 потік CPU) у фоновому воркері | Implemented+Tested | silero.test.ts: 4/4 фрази eSpeak, акорд відкинуто; E2E: демо — 4 ділянки, Silero |
| Фоновий аналіз: пауза / продовження / скасування, кешування результатів у проєкті | Implemented (E2E — запуск і результат) | analysis.worker.ts |
| Рівні пристроїв (lite/standard/pro) і політика навантаження (рушій, лише під час заряджання) | Implemented+Tested | device.test.ts; E2E Models |
| Менеджер моделей зі згодою; ASR (Whisper tiny/base/small), переклад (OPUS-MT en→uk), ембедінги голосу (WavLM) через transformers.js | **Implemented, NOT verified with real weights** (Hugging Face недоступний із середовища) | mlcore.test.ts (логіка з заглушками); E2E: без моделі — чесна відмова |
| Демо: синтетичне мовлення eSpeak (2 голоси) + музичний акорд, SRT з реальних тривалостей | Implemented | scripts/make_fixtures.sh |

## Сесія 4 — застосунки Windows і Android, сповіщення про оновлення (D-018)
| Функція | Статус | Доказ |
|---|---|---|
| Сповіщення про нову версію (GitHub Releases), кнопка «Оновити»/«Пізніше», відмова під час запису/обробки/збереження | Implemented+Tested (web) | updates.test.ts (порівняння версій, вибір APK); E2E: немає смуги для старішої версії, є для 9.9.9, «Пізніше» ховає; docs/previews/11_update_banner.png |
| Windows-застосунок (Electron 45, NSIS-інсталятор, `app://studio`, electron-updater: завантаження/встановлення лише за кліком) | **Implemented, NOT built here** (Electron-бінарники заблоковані) | desktop/: `npm run check` (синтаксис + 3 тести протоколу/шляхів); збірка — workflow Release |
| Android-застосунок (Capacitor 8.6.3, мікрофон, експорт через системне меню «Поділитися», власні іконки) | **Implemented, NOT built here** (Gradle/Google Maven заблоковані) | mobile/android; nativeSave.test.ts; збірка — workflow Release |
| macOS (dmg x64/arm64, непідписаний, оновлення через сторінку завантаження) і Linux (AppImage з оновленням за кліком, deb) | Implemented; збірка — у GitHub Actions, запуск на macOS/Linux не перевірявся | desktop/package.json, release.yml (D-019) |
| CI (ci.yml) і release.yml (кожен пуш: exe+APK як artifacts; реліз — тег або «Run workflow»: чернетка → exe+latest.yml+apk → публікація) | Implemented+Tested у GitHub Actions (реліз v0.5.0 опубліковано) | .github/workflows |
| Єдина версія: version.json → web/desktop/mobile/Android versionCode | Implemented | scripts/set-version.mjs |

## Сесія 5 — фоновий аналіз
| Функція | Статус | Доказ |
|---|---|---|
| Автоаналіз у фоні: панель у кутку (етапи, %, орієнтовний час), «Пауза», «Пропустити сцени», «Скасувати»; програма не блокується | Implemented+Tested | E2E 15b; бенчмарк у TEST_REPORT |
| Сканування сцен: прискорене відтворення до 16×, паралельно з Silero, тайм-аути (не зависає), відкат на seek | Implemented+Tested | 10-хв відео 94 с → 42 с; демо 6 с/11 с |
| Захист: результат аналізу не застосовується, якщо за цей час відкрито інший проєкт | Implemented | autoprep.ts |

## Сесія 6 — v0.6.0: швидкість, простий режим, анімації (D-020, D-021)
| Функція | Статус | Доказ |
|---|---|---|
| C++ polyphase sinc resampler у wasm (частинами) | Implemented+Tested | native test_resample 4/4; vitest resample-wasm 3/3 |
| Паралельний Silero (N воркерів, межі в паузах) | Implemented+Tested (паралельність перевірено юніт-тестом; у середовищі 2 ядра → 1 воркер) | silero.test.ts; device.test.ts |
| Сцени за ключовими кадрами (mp4box + WebCodecs) з уточненням у GOP | Implemented+Tested | 5-хв відео: 103 с і 194 с точно за 2,1 с; демо 6 с/11 с |
| Потоковий звук довгих фільмів (>20 хв) | Implemented+Tested | 25-хв фільм: 3 фрази на 60/700/1400 с, усього 24 с |
| Імпорт не падає при переповненому сховищі | Implemented+Tested | QuotaExceeded у headless → імпорт і аналіз пройшли |
| Простий режим: кроки, огляд, авто-проєкт, чекліст, результат, підказка запису, експорт однією кнопкою, авто-перехід до наступної репліки | Implemented+Tested | E2E 17; docs/previews/12–17 |
| Анімації/прогрес усіх процесів, reduced-motion, легший режим для слабких пристроїв | Implemented | візуальна перевірка знімків |

## Сесія 7 — v0.7.0
| Функція | Статус | Доказ |
|---|---|---|
| Швидкий експорт відео: копіювання відеопотоку (H.264/HEVC/VP9/AV1, B-кадри), кодується лише звук; великі файли пишуться на диск | Implemented+Tested | E2E md5-ідентичність; 10 хв → 15 с; 25 хв → 53 с |
| Оригінальний звук довгих фільмів у готовому відео (потоково) | Implemented+Tested | 25-хв фільм: мовлення присутнє у файлі |
| Фон без голосів оригіналу (Spleeter 2-stems ONNX, за кліком) | Implemented+Tested (CI зі справжньою моделлю) | голос −20…−31 дБ, музика без змін |
| «Отримати текст реплік» у простому режимі (Whisper + переклад) | Implemented+Tested (CI) | 4/4 репліки з текстом і перекладом |
| Оцінка дублів, автовибір найкращого, попередження про довжину тексту | Implemented+Tested | takeqc 5 тестів; E2E |
| Мініатюри кадрів, шаблони проєктів, гарячі клавіші, звіт діагностики, переклад назв дій | Implemented+Tested | E2E 15c |
| Розділення голосу для відео > 20 хв (частинами, стиснутий фон M4A) | Implemented+Tested (CI) | 21 хв: 197,5 с, голос −29…−46 дБ, музика 0,0 дБ |
| Зміна гарячих клавіш; незалежність від розкладки | Implemented+Tested | E2E 15c (N→M) |
| Звук фільму > 20 хв у редакторі (був вимкнений — помилка) | Fixed | runtime.attachVideo(audible) |

## Сесія 8 — v0.8.x–v0.9.0
| Функція | Статус | Доказ |
|---|---|---|
| Гучність за стандартом під час експорту (BS.1770, два проходи, true-peak лімітер), аудіо і відео | Implemented+Tested | loudness 5 тестів; E2E 10d: ffmpeg ebur128 I = −22,9 LUFS для цілі −23 |
| Підгонка дубля під довжину репліки (WSOLA, тон не змінюється, до ±15 %), автоматично після дубля | Implemented+Tested | test_timestretch (C++), resample-wasm stretch; E2E |
| Звучання приміщення сцени (T60 з оригінального діалогу → реверберація дубля; сухі сцени пропускаються) | Implemented+Tested (синтетичні сигнали) | room 3 тести. На реальних фільмах на слух не перевірено |
| Вибір моделі розпізнавання (tiny/base/small) за класом пристрою; мова визначається автоматично; WebGPU, якщо є | Implemented+Tested (CI, whisper-base, авто-мова) | ML online (4 репліки демо, середня повнота слів / час на CPU раннера): tiny 0,63 / 5 с; base 0,80 / 8 с; small 0,85 / 25 с. small правильно чує «can still» там, де tiny чує «can't» |
| Розділення персонажів за голосовими ембедінгами (wavlm-sv), також для фільмів > 20 хв | Implemented+Tested (CI, демо з 2 синтетичними голосами) | k=2, silhouette 0,83, репліки 1/3 і 2/4 у різних групах |
| Сценарій актора: A4 для друку/PDF (репліки, таймкоди, тривалість, попередня репліка як контекст, підказка про довжину), script.html у пакеті актора; на ПК — справжній PDF (printToPDF в ізольованому вікні без скриптів і мережі) | Implemented+Tested (веб: діалог друку; ПК: самоперевірка Electron у Release/Linux, A4, кирилиця читається pdftotext). На Windows/macOS PDF окремо не перевірявся | actorscript 4 тести; E2E «actor script» |
| Режим «Записати всі репліки персонажа»: після дубля вибирається наступна незаписана репліка цього персонажа | Implemented+Tested | actorscript; E2E «record-all-lines» |
| Запис автоматизації гучності фейдером під час відтворення: Touch / Latch / Write (один крок скасування на прохід; значення −24…+6 дБ поверх гучності доріжки) | Implemented+Tested | autowrite 6 тестів; E2E 7b (перетягування мишею в Latch: 12 точок, утримання до зупинки) |
| Автоматизація панорами: крива в C++ рушії (ABI 6, точність до блоку, закон −3 дБ), запис ручкою Touch/Latch/Write, пунктир на таймлайні, експорт у REAPER (PANENV2, знак інвертовано за форматом REAPER) | Implemented+Tested (у самому REAPER файл не відкривали — його тут немає) | test_engine pan_automation; autowrite 7; formats rpp envelopes; E2E 7c |
| Вікно «Налаштування» в усіх режимах: загальні, мікрофон і звук, запис (проєкт і нові проєкти), текст і переклад, експорт, модулі, швидкодія, клавіші, сховище, оновлення, про програму | Implemented+Tested | E2E 17b (11 розділів, Esc/✕, збереження налаштування після перезавантаження), скриншоти ПК і телефон |
| Кнопка «Оновлення» у верхній панелі: перевірити зараз, встановити | Implemented+Tested (веб); на ПК через electron-updater | E2E 17b; updates.checkForUpdates |
| Модулі встановлюються разом із програмою: Whisper tiny/base/small і OPUS-MT в інсталяторах для ПК (Apache-2.0 за картками моделей); WavLM і Spleeter автоматично під час першого запуску (ліцензія ваг не заявлена — не розповсюджуємо) | Implemented; перевіряється в Release/Linux: офлайн-самоперевірка лише з вбудованими моделями + автовстановлення решти | scripts/fetch_models.mjs (SHA-256 у MANIFEST.json), desktop/models.js (кілька коренів, офлайн-режим), web/src/app/modules.ts |

## Що залишилось і чому (стан «завершення» в межах цього середовища)
- **Blocked середовищем:** Flutter/Android/iOS-збірки, нативний аудіо I/O (Oboe/AAudio/Core Audio), ML-моделі (ASR/MT/сепарація/TTS) — хости SDK і моделей повертають 403. Перевірка BAT/PS1 на Windows і фізичні тести телефона — немає обладнання.
- **Not started (реалізовні тут у наступних сесіях):** формант-шифт, sidechain-компресія, stream-copy відео (без перекодування), PTS-демукс для VFR, режими write/touch/latch автоматизації, синхронізація команди/ролі.

## Точка продовження (наступні ID)
1. Перевірити `START_PREVIEW.bat` на Windows 10 (8 GB) і зафіксувати результат.
2. P0-13+: копіювання відеопотоку без перекодування (потрібен демуксер), MOV/MKV, міграція з застарілого mp4-muxer на mediabunny після рішення щодо MPL-2.0.
3. PTS-точний seek: демуксер для отримання реальних timestamp кадрів (VFR).
4. Ручне редагування точок автоматизації, pan/send-автоматизація, режими write/touch/latch (гучнісна автоматизація + авто-дакінг уже є).
5. Sends/buses, sidechain ducking (музика під діалог).
6. Flutter/Android: після рішення власника — NDK/Oboe-збірка `native/` + FFI (C ABI v3 готовий).
7. ASR: whisper.cpp → wasm або localhost-worker після згоди на завантаження моделі й перевірки ліцензії/SHA256.
