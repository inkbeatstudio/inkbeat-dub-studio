# TEST_REPORT

## Environment (фактичне)
- Платформа розробки: Linux x86_64 (хмарний контейнер), 2 vCPU, 7.8 GB RAM. **Не Windows і не телефон.**
- Node.js 22.23.5; TypeScript 5.9.3; esbuild 0.28.2; vitest 2.1.9; fake-indexeddb 6.2.9 (лише тести).
- clang 18.1.3 (wasm32 + wasm-ld), g++ 13.3.0, CMake 3.28.3.
- Google Chrome for Testing 158.0.8127.88 (headless) через Playwright 1.63.0 (Python).
- Мікрофон: фейковий пристрій Chrome (`--use-fake-device-for-media-stream --use-file-for-fake-audio-capture=fixtures/fake_mic.wav`) — **simulated input**, у застосунку позначається SIMULATED INPUT.

## Команди
```
./RUN_TESTS.sh                    # усе нижче разом; лог: tests/logs/run_tests.log
cmake -S native -B native/build && cmake --build native/build -j2 && (cd native/build && ctest --output-on-failure)
cd web && npx tsc -p . && npx vitest run
node scripts/build.mjs && node scripts/serve.mjs 8799 & python3 tests/e2e/test_workbench.py --url=http://127.0.0.1:8799/
```

## Результати останнього прогону (2026-12-07)
| Рівень | Набір | Результат |
|---|---|---|
| Native C++ (host) | dsp (16), loudness (7), engine (12), restore (7) | **4/4 suites, 42/42 cases pass** |
| Web unit (66) | time, model/edit/history/migration, formats (SRT/VTT/ASS/CSV/WAV/ZIP/RPP), wasm (спільний рушій), storage (IndexedDB), archive, VAD/QC | **66/66 pass** (+ шини, реставрація через wasm, міграція v4, макроси, глосарій, медіатека) |
| Type check | `tsc --noEmit` strict | pass |
| Browser E2E | tests/e2e/test_workbench.py | **26/26 pass** |

### Ключові виміряні значення (а не цілі)
- EQ peak +6 дБ @1 кГц: виміряно 6.0 ± 0.1 дБ; HPF 80 Гц: −3.0 ± 0.2 дБ на 80 Гц, < −20 дБ на 20 Гц.
- Компресор (−18 дБ, 4:1, knee 0, вхід −6 dBFS): вихідний пік −15 ± 0.6 дБ.
- Лімітер −1 dBFS: жодного семпла вище стелі на сигналі +6 dBFS.
- Loudness: стерео синус 1 кГц −23 dBFS → −23.0 ± 0.1 LUFS (host і wasm); EBU 3342-подібний тест LRA → 10 ± 1 LU; true-peak інтерсемпл-пік детектується (семпл-пік −3.01 дБ, TP > −0.6 дБ).
- Спектральний денойз (синтетичний шум + тон 440 Гц): шум ≤ −12 дБ, кореляція з тоном > 0.98. **Синтетичний тест, не гарантія на реальних записах.**
- Автоматизація гучності: лінійна в дБ, 0 → −6.02 дБ за 1000 семплів: у середині −3.01 дБ (±1e-4), незалежна від розбиття на блоки.
- Реставрація (синтетичні сигнали): дехам 50 Гц/150 Гц < −30 дБ при 1030 Гц ±0.5 дБ; деклік 6/6 імпульсів, похибка < 0.03, 0 хибних на синусі й білому шумі; WSOLA ×1.25/×0.8 — частота 440 ± 6 Гц; pitch ±12 півтонів — 600/150 Гц ± 10/5 Гц; спектрограма — пік у біні 64 для 3 кГц.
- Match EQ: різниця форми спектра «6–10 кГц vs 400–1200 Гц» до еталона після обробки < 1 дБ (до: 8.8 дБ); рівень нейтральний за задумом. Дереверберація (синтетична кімната RT60 0.8 с): хвіст −6 дБ і більше, прямий звук ±3 дБ.
- Aux-шина: без посилу після імпульсу тиша, з посилом — хвіст реверберації; рендер незалежний від розбиття (< 1e-6).
- Вирівнювання гучності в E2E: −11.8 → −23.0 LUFS, TP −0.28 → −11.48 dBTP.
- Рендер незалежний від розбиття на блоки (preview == export): макс. різниця < 1e-6 (host і wasm).
- E2E експорт міксу: 48000 Гц, 24-bit, 2 канали, 768000 кадрів = точна довжина таймлайну 16 с; пік ≈ 0.44.
- Відеоекспорт E2E: MP4 `h264` + `opus` (AAC-енкодер відсутній у Chrome for Testing на Linux), тривалість 16.020 с (Opus priming), ffmpeg декодує без помилок, кадр 1.5 с показує таймкод 00:00:01:13 (кадр 38 = 1.52 с) з вшитим текстом репліки.
- QC-рендер міксу демо (16 с): ≈ 0.4 с, ≈ 39× реального часу (headless Chrome, цей контейнер).
- Дрейф A/V у headless Chrome: середній ≈ 21 мс, макс. ≈ 53 мс, 0 жорстких ресинхронізацій (вимір через `HTMLVideoElement.currentTime`; headless без реального аудіовиходу — **не репрезентативно** для ПК користувача чи телефона).

## E2E сценарій (усі pass)
boot → create project/autosave → import MP4+SRT (4 репліки) → запис дубля з simulated mic (пре-рол, відлік, автостоп) → імпорт WAV-дубля → затвердження → макрос Action Builder (+undo/redo) → 2 aux-шини → пресет EQ + A/B → авто-дакінг → відтворення → експорт WAV (перевірено декодуванням) → експорт SRT → експорт MP4 з вшитими субтитрами (ffprobe/ffmpeg) → reload (персистентність) → service worker → QC з LUFS → вирівнювання до −23 LUFS → медіатека → «краш» під час запису (reload) → відновлення з журналу → 5 візуальних знімків без горизонтального переповнення → без помилок консолі.

## Skipped / Blocked / Not executed
- **BAT/PS1 на Windows** — не виконувались (немає Windows; завантаження PowerShell для Linux заблоковане політикою середовища).
- **Flutter/Android/iOS збірки** — Blocked: Flutter SDK недоступний (storage.googleapis.com, pub.dev → 403 від проксі). iOS — потребує macOS.
- **REAPER**: RPP перевірено лише структурним парсером у тестах; відкриття в REAPER не виконувалось.
- **Калібрування затримки loopback** — немає фізичного loopback; автотесту немає.
- **Фізичні тести телефона** (latency, USB, Bluetooth, переривання, нагрів, батарея) — Deferred до появи обладнання.
- Golden-тести Flutter — не застосовно (Flutter відсутній); замінено браузерними скриншотами `docs/previews/`.

## Перший запуск на Windows (користувач, 2026-12-07, Git Bash / MINGW64)
- `git clone` — OK (521 об'єкт, 16.9 MiB).
- `START_PREVIEW.bat` — **FAIL**: «Server did not become ready … Processing -File 'D:\…' failed because the file does not have a '.ps1' extension». Причина: Windows PowerShell 5.1 склеює `Start-Process -ArgumentList` без лапок, а шлях проєкту `D:\Нова папка (2)\…` містить пробіли.
- Виправлення: гілка `fix/windows-launcher-paths` — дочірнім процесам передаються лише відносні шляхи, `serve.ps1` визначає `dist\` у тілі скрипта. **Очікує повторної перевірки на Windows.**

## Прогін сесії 3 (2026-12-07, гілка feature/auto-dub-pipeline)
- Native C++: 4/4 набори, 42 кейси — pass. Web unit: **71/71** pass. Browser E2E: **28/28** pass.
- Автопідготовка на демо-відео: 4 ділянки мовлення, 2 голоси (silhouette 1.00 — синтетичні тони 220/330 Гц, реальні голоси дадуть гірше розділення), 2 зміни сцен = еталон `ffmpeg select=gt(scene,0.3)`: 6.0 с і 11.0 с.
- Оцінка висоти тону (синтетичний гармонічний сигнал): похибка < 3% для 110/220/330 Гц.

## Прогін сесії 3b (2026-12-07)
- Native C++ 42/42 · Web unit **78/78** · Browser E2E **30/30** · exit 0.
- Silero VAD v5 (реальна модель) на `tests/e2e/fixtures/speech_two_voices.wav` (eSpeak NG: 4 фрази двома голосами + 3 с акорд): 4 ділянки, межі ±0.3/0.4 с від еталона, макс. імовірність мовлення на акорді < 0.5; енергетичний VAD той самий акорд хибно вважає мовленням. 18.7 с аудіо — ≈0.5 с (Node, 1 потік).
- У браузері (E2E, воркер): демо-відео — 4 ділянки (Silero), 2 голоси (silhouette 0.88), 2 сцени.
- ASR/MT/ембедінги: перевірено лише оркестрацію з заглушками; реальні ваги не завантажувались (huggingface.co недоступний). **Не верифіковано.**

## Повторний запуск на Windows (користувач, 2026-12-07 22:20)
- `START_PREVIEW.bat` з гілки з виправленням шляхів — **OK**: застосунок відкрився на http://127.0.0.1:8765/ у Chrome (Windows 10, шлях із кирилицею й пробілами). Знімок користувача: Visual Lab з рамкою iPhone Pro Max.
- Зауваження користувача: системні скролбари не відповідають дизайну → виправлено (тонкі тематичні скролбари для dark/light/contrast; у смугах вкладок і статусу повзунок прихований, прокрутка колесом/свайпом лишилась).

## Прогін сесії 4 (2026-12-07, desktop/Android)
- `node scripts/build.mjs` → dist, build-info version 0.5.0, wasm true.
- `cd web && npx tsc -p . && npx vitest run` → 15 файлів, **81/81 passed** (нові: updates.test.ts 2, nativeSave.test.ts 1).
- `cd desktop && npm run check` → node --check main/preload/paths + **3/3** node:test (мапінг app:// URL, захист від виходу за корінь, MIME).
- E2E `python3 tests/e2e/test_workbench.py` → **32/32 passed** (нові: банер оновлення ×2; GitHub API підмінено в тесті).
- `npx cap add android` / `cap sync` → Android-проєкт згенеровано (Capacitor 8.6.3; Capacitor 9 відмовив: потрібен Node ≥ 24).
- **Не виконувалось тут:** Electron-запуск, electron-builder, Gradle-збірка APK (services.gradle.org, dl.google.com, GitHub-бінарники Electron → 403). Результат буде у прогоні workflow Release на GitHub.

## Перший реліз v0.5.0 (2026-12-07 23:00, GitHub Actions run 47917424842, запуск власником)
- Jobs: web ✓, windows ✓, android ✓, publish ✓. Реліз v0.5.0 опубліковано.
- Файли: INKBEAT-DUB-STUDIO-Setup-0.5.0.exe (130 081 206 B) + .blockmap + latest.yml (version 0.5.0, sha512 збігається з розміром файла), INKBEAT-DUB-STUDIO-0.5.0.apk (13 052 330 B).
- APK зібрано гілкою release-підпису (немає попередження про debug-ключ, ім'я без «-debug») → секрети підпису діють.
- Не перевірено: встановлення й запуск exe/APK на реальних пристроях; сценарій оновлення 0.5.0 → 0.5.1 (потребує наступного релізу).
