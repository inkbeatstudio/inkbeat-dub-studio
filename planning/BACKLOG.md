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
