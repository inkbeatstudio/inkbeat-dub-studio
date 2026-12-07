# Фази
0: inventory, licenses, ADR/audio/video technical spikes, architecture decisions, preview skeleton.
1: shared Flutter UI + browser preview, projects/storage/import/playback/autosave/recovery.
2: native engine recording/playback/timeline/waveforms/basic mixer/WAV.
3: ADR cues/characters/script/pre-roll/countdown/takes/loop/calibration.
4: EQ/compressor/gate/deesser/limiter/denoise/FX chains/A-B/loudness.
5: local ASR/VAD/subtitles/SRT/ASS/model manager.
6: smart FX/QC/alignment/batch/macros.
7: diarization/translation/separation/acoustic matching/advanced ADR.
8: stems/BWF/RPP/multi-audio/render queue/offline team packages.
9: TTS/consented voice profiles/sound design/AUv3/multichannel/spectral/companion/optional server.
10: host/web/CI optimization, accessibility, privacy/store preparation; physical validation and final release deferred until hardware is available.
Each phase must compile/test where possible; no fake UI. First vertical slice crosses phases 1–3 before expanding. No dates promised.
