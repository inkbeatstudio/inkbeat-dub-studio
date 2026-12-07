# Робоча браузерна студія — пріоритет P0
Створи Flutter Web із тим самим UI, domain model, командами редагування і design system, що й мобільний застосунок. Використовуй conditional imports та окремі platform adapters: native C++/FFI, web APIs, test fixtures. Не створюй незалежну копію дизайну. CONCEPT.html лише референс.

## Запуск
START_PREVIEW.bat і .ps1 перевіряють наявність Flutter/браузера, запускають локальний dev server на 127.0.0.1:8765 (або вільному порту), чекають readiness і відкривають фактичний URL. Не відкривати мережевий доступ за замовчуванням. STOP_PREVIEW завершує лише власний процес. Додай BUILD_WEB.bat, START_PREVIEW_RELEASE.bat, RUN_TESTS.bat, BUILD_ANDROID.bat. Збережи інструкції, логи та фактичну адресу. Hot reload/restart залежно від SDK. Не вимагати телефона, Docker або емулятора. Release web serve через localhost, не file://.

## Реальні операції в браузері
- Імпорт локального відео/аудіо, відтворення, seek, waveform із декодованих семплів, керування гучністю, mute/solo, timeline, trim/split/move, undo/redo, cue/character/take editor.
- Запис із мікрофона ПК через getUserMedia/MediaRecorder або AudioWorklet за наявності дозволу; якщо мікрофон недоступний — імпорт WAV як дубль. Реальні формати запису перевіряти, не перейменовувати WebM на WAV.
- Реальний web DSP: Web Audio API для gain/pan/EQ/compressor та підтримуваних ефектів; OfflineAudioContext або перевірений WASM для offline render, A/B та WAV export. За можливості компілювати спільний C++ DSP у WASM; не вважати Web Audio і native DSP автоматично ідентичними.
- SRT import/edit/export, локальне збереження через IndexedDB/OPFS за підтримки, quota/error handling, project archive export/import. Не гарантувати збереження браузерного кешу; попереджати про резервну копію. Великі медіа обробляти з обмеженням RAM.
- ASR/translation/separation через сумісний локальний WASM або необов'язковий localhost worker на ПК, лише після перевірки ліцензій і ресурсів. Не надсилати медіа назовні. Неімітувати результат ML. Відеоекспорт через підтримуваний WebCodecs/muxer або локальний backend після перевірки; якщо недоступний, показати обмеження.
- Capability panel для кожної функції: REAL WEB / REAL LOCAL WORKER / NATIVE ONLY / DEMO / UNAVAILABLE. Demo fixtures ізольовані, чітко позначені. Непідтримувані кнопки не видають фіктивний успіх.

## Visual Lab
Перемикач phone/tablet/desktop, portrait/landscape, custom width/height, safe areas, text scale, theme, language. Усі робочі простори, component gallery, реальний demo project із легальними тестовими медіа. Знімки у docs/previews/ після кожної великої зміни. Додай index.html або локальну сторінку звіту з посиланнями на актуальний preview, screenshots, результати тестів і capability matrix. Не публікувати приватні медіа.

## Приймання
На ПК без телефона користувач запускає один BAT, бачить студію, імпортує підтримуване відео, створює репліку, додає WAV або записує мікрофон, редагує, прослуховує, застосовує реальний EQ, експортує WAV/SRT, повторно відкриває проєкт. Автоматизований E2E тест перевіряє цей сценарій із тестовими файлами. Фактичні непідтримувані операції документуються, а не приховуються.
