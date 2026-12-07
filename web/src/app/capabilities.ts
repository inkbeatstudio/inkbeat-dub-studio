// Capability matrix shown in the app (Models & capabilities). Statuses must
// reflect what is actually implemented and tested — see planning/STATUS.md.
export type CapStatus = 'real' | 'partial' | 'native' | 'demo' | 'unavailable';
export interface Capability { area: string; feature: string; status: CapStatus; note: string }

export const CAPABILITIES: Capability[] = [
  { area: 'Engine', feature: 'Shared C++ DSP/mixer engine (wasm32 in browser)', status: 'real', note: 'Same C++ code is unit-tested on host (CTest) and runs in the AudioWorklet and offline export.' },
  { area: 'Engine', feature: 'Native mobile audio (Oboe/AAudio, Core Audio), Dart FFI', status: 'native', note: 'Not built: Flutter/Android/iOS toolchains unavailable in this environment. C ABI is ready for FFI.' },
  { area: 'Projects', feature: 'Create/open/autosave/revisions/recovery (IndexedDB)', status: 'real', note: 'Atomic revision writes, last 20 revisions, falls back to previous revision on corruption. Browser storage can be cleared by the user/browser — export archives.' },
  { area: 'Projects', feature: 'Project archive export/import (.inkbeat.zip)', status: 'real', note: 'Manifest with CRC32, path traversal/size checks. ZIP64 (>4 GB) not implemented.' },
  { area: 'Media', feature: 'Import video (MP4/WebM/MOV if browser decodes) and audio', status: 'real', note: 'Codec support depends on the browser. Original audio decoded into the engine up to 20 min; longer files: video only.' },
  { area: 'Media', feature: 'Frame-accurate VFR seek by PTS', status: 'partial', note: 'Browser exposes currentTime only; seeks are time-based. True PTS mapping needs a demuxer (planned).' },
  { area: 'Playback', feature: 'Transport, audio-master clock, video slaving, drift measurement', status: 'real', note: 'Drift is measured from HTMLVideoElement.currentTime on this PC.' },
  { area: 'Recording', feature: 'Microphone recording (raw float PCM via AudioWorklet)', status: 'real', note: 'No lossy codec; stored as WAV. Chunks journaled to IndexedDB during capture for crash recovery.' },
  { area: 'Recording', feature: 'Pre-roll, three beeps, countdown, auto stop, punch per cue, loop', status: 'real', note: 'Beeps go to output only (use headphones).' },
  { area: 'Recording', feature: 'Latency calibration (loopback clicks)', status: 'real', note: 'Requires speakers+mic or a loopback cable; manual offset also available. Bluetooth adds large, variable latency.' },
  { area: 'Recording', feature: 'Simulated input (browser fake capture) for tests', status: 'demo', note: 'Takes captured from a fake device are labeled SIMULATED INPUT.' },
  { area: 'ADR', feature: 'Cues, characters, takes, comping, ratings, approval, retakes', status: 'real', note: 'Originals are never modified; selecting a take mutes the others.' },
  { area: 'ADR', feature: 'Rythmo band, scrolling script', status: 'real', note: 'Text stretched to cue duration.' },
  { area: 'Timeline', feature: 'Move/trim/split/duplicate/delete, snap, zoom, fades, clip gain, undo/redo', status: 'real', note: 'Crossfades = overlapping clips with fades. Ripple, slip, time-stretch not implemented.' },
  { area: 'Timeline', feature: 'Automation envelopes', status: 'unavailable', note: 'Not implemented yet.' },
  { area: 'Mixer', feature: 'Gain/pan/mute/solo/phase, peak meters, comp GR, master', status: 'real', note: 'Sends/buses/sidechain not implemented.' },
  { area: 'DSP', feature: 'HP/LP, 4-band parametric EQ, gate, de-esser, compressor, saturation, delay, reverb, limiter, DC removal', status: 'real', note: 'Measured in host tests (frequency response, static curves, ceilings, NaN). Presets are starting points, not tuned on a corpus.' },
  { area: 'DSP', feature: 'Spectral denoise (STFT, noise profile)', status: 'real', note: 'Offline, creates a processed copy. Host test: ≥12 dB noise reduction on synthetic signal. Not a guarantee for real recordings.' },
  { area: 'DSP', feature: 'Loudness BS.1770 (integrated, LRA, true peak), clip analysis', status: 'real', note: 'Verified on EBU-style sine test signals in host and wasm tests.' },
  { area: 'DSP', feature: 'Dereverb, declick, dehum, pitch/formant, time-stretch, match EQ', status: 'unavailable', note: 'Not implemented yet.' },
  { area: 'Analysis', feature: 'Voice activity detection → cue suggestions', status: 'partial', note: 'Energy-based (no ML); cannot separate speech from music/SFX. Marked VAD + confidence, needs review.' },
  { area: 'ML', feature: 'ASR (whisper.cpp / sherpa-onnx)', status: 'unavailable', note: 'No model downloaded/approved; model hosts are not reachable from the build environment. Model Manager below lists candidates.' },
  { area: 'ML', feature: 'Machine translation', status: 'unavailable', note: 'Manual translation workflow only.' },
  { area: 'ML', feature: 'Dialogue/music separation, diarization, TTS', status: 'unavailable', note: 'Heavy models deferred (licenses + resources).' },
  { area: 'Subtitles', feature: 'SRT/VTT/ASS import/export, edit, shift, split/merge, search/replace, CPS/overlap checks', status: 'real', note: 'ASS: Dialogue events + one style; override tags are stripped on import.' },
  { area: 'Subtitles', feature: 'Burn-in subtitles into video', status: 'partial', note: 'Via MP4 export (canvas text, one default style; ASS styling not applied).' },
  { area: 'QC', feature: 'Takes/approval/script/sync/media/subtitle/loudness/true-peak checks', status: 'real', note: 'Loudness targets are common published values — verify against your delivery spec.' },
  { area: 'Export', feature: 'WAV/BWF mix, stems per track, cue range (16/24/32f)', status: 'real', note: 'Each file decoded back and verified (frames, rate, channels, bext TimeReference).' },
  { area: 'Export', feature: 'REAPER .RPP package', status: 'partial', note: 'Generated + structurally tested; not yet opened in REAPER by the developer.' },
  { area: 'Export', feature: 'CSV/JSON cue sheet, actor package (offline)', status: 'real', note: 'Stable cue IDs for round-trip.' },
  { area: 'Export', feature: 'MP4 video with the new mix (WebCodecs + mp4-muxer)', status: 'partial', note: 'Re-encodes video frame by frame (slow for long videos); codec depends on browser (H.264/VP9 + AAC/Opus). Output verified by parsing the MP4. MOV/MKV, FLAC/MP3 not implemented.' },
  { area: 'Team', feature: 'Roles, sync, remote sessions', status: 'unavailable', note: 'Offline packages only.' },
  { area: 'UI', feature: 'Ukrainian/English, dark/light/high-contrast, text scale, phone/tablet/desktop layouts, Visual Lab', status: 'real', note: 'Browser device presets are viewport sizes, not hardware emulation.' },
];

export interface ModelCandidate { id: string; task: string; license: string; size: string; status: string }
export const MODEL_CANDIDATES: ModelCandidate[] = [
  { id: 'whisper.cpp (ggml base/small)', task: 'ASR', license: 'MIT (code), MIT (OpenAI Whisper weights)', size: '~142–466 MB', status: 'Not installed — needs download consent, SHA256 pinning and resource test' },
  { id: 'Silero VAD', task: 'VAD', license: 'MIT', size: '~2 MB', status: 'Not installed — energy VAD used instead' },
  { id: 'sherpa-onnx models', task: 'ASR/TTS', license: 'Apache-2.0 (code); per-model licenses vary', size: 'varies', status: 'Not evaluated' },
  { id: 'Piper voices', task: 'TTS', license: 'MIT (code); per-voice licenses vary', size: '~20–60 MB', status: 'Deferred (phase 9), consent rules required' },
  { id: 'Demucs / MDX-Net / RoFormer', task: 'Separation', license: 'MIT/various; weights vary', size: '80 MB–1 GB+', status: 'Deferred — desktop companion; not dialogue-specific' },
];
