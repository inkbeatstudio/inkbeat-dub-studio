# Початковий backlog (P0)
| ID | Завдання | Приймання |
|---|---|---|
| P0-01 | Inventory & licenses | Actual tool versions, disk, blockers, dependency matrix |
| P0-02 | Shared Flutter preview | localhost, phone/tablet, labeled demo, no overflow |
| P0-03 | Project persistence | create/reopen, migration, atomic save, recovery test |
| P0-04 | Media import/play | legal MP4 fixture, PTS seek, error states |
| P0-05 | Native audio spike | host DSP tests, real browser recording/playback or WAV input, Android compile; device runtime deferred |
| P0-06 | ADR cue/takes | stable IDs, multiple takes, original preserved |
| P0-07 | Sync | measured latency/drift, manual offset, video+voice playback |
| P0-08 | WAV export | actual file, sample count and channel verification |
| P0-09 | Recovery | forced termination, committed takes survive |
| P0-10 | Basic timeline/mixer | move/trim/gain/mute/solo/undo with real audio |
| P0-11 | EQ/compressor | measurable DSP response, bypass, A/B |
| P0-12 | SRT | import/edit/export roundtrip |
| P0-13 | Video export | actual muxed file with verified duration and audio |
Expand remaining requirements from docs into traceable backlog before each phase. P0-13 may be blocked by codec support; document explicitly.


| P0-14 | Web workbench | actual local media, WAV take, DSP, export and reopen E2E |
| P0-15 | Host QA | CTest, browser E2E, golden screenshots, Android compile where available |
| P0-16 | Preview launcher | one-click localhost, readiness, actual URL, safe stop |
| P0-17 | Capability report | real/demo/native-only/unavailable per feature |
Після P0 продовжувати всі доступні фази без погодження.

---
## Статус P0 на 2026-12-07
Див. planning/STATUS.md (таблиця з доказами). Done: P0-01..12, P0-14, P0-17. Partial/неперевірено: P0-15 (Android — Blocked), P0-16 (не запускалось на Windows). Not started: P0-13.

## Розгорнутий backlog (наступні фази)
| ID | Завдання | Залежності | Приймання | Статус |
|---|---|---|---|---|
| P1-01 | Відеоекспорт WebCodecs + MP4 mux (нове аудіо, оригінальне відео без перекодування де можливо) | ліцензія муксера | файл відкривається, тривалість/аудіо перевірені ffprobe | Not started |
| P1-02 | PTS-демукс для frame-accurate seek (VFR) | P1-01 (той самий демуксер) | seek на відомі PTS тестового VFR-файлу | Not started |
| P1-03 | Automation envelopes (volume/pan/mute) у C++ + UI | — | sample-accurate тест рампи | Not started |
| P1-04 | Buses/sends, sidechain ducking | P1-03 | тест маршрутизації, відмова від циклів | Not started |
| P1-05 | Ripple/slip edit, crossfade-редактор | — | domain-тести | Not started |
| P1-06 | Дереверб/деклік/дехам (offline) | — | вимірювання на синтетичних сигналах | Not started |
| P1-07 | Action Builder (декларативні макроси, dry-run, undo) | QC | тест ланцюжка analyze→repair→QC | Not started |
| P1-08 | ASR (whisper.cpp wasm або localhost worker) + Model Manager із SHA256 | згода на завантаження, ліцензія | WER на власному тестовому записі | Blocked (моделі) |
| P1-09 | Повернення пакету актора (імпорт дублів за cue ID) | є matchReturnedTakes() | E2E імпорт ZIP | Partial |
| P1-10 | Android: NDK/Oboe збірка native/, FFI | рішення D-001 | Gradle build | Blocked |
| P1-11 | Перевірка START_PREVIEW на Windows 10 | ПК користувача | URL відкривається, STOP працює | Pending |
