// Mirror of native/dsp/ib_engine.h `FxParam` (ABI). Verified against the wasm
// export ib_fx_param_count() in unit tests.
export const FX = {
  HP_ON: 0, HP_FREQ: 1, LP_ON: 2, LP_FREQ: 3,
  EQ1_ON: 4, EQ1_TYPE: 5, EQ1_FREQ: 6, EQ1_GAIN: 7, EQ1_Q: 8,
  EQ2_ON: 9, EQ2_TYPE: 10, EQ2_FREQ: 11, EQ2_GAIN: 12, EQ2_Q: 13,
  EQ3_ON: 14, EQ3_TYPE: 15, EQ3_FREQ: 16, EQ3_GAIN: 17, EQ3_Q: 18,
  EQ4_ON: 19, EQ4_TYPE: 20, EQ4_FREQ: 21, EQ4_GAIN: 22, EQ4_Q: 23,
  GATE_ON: 24, GATE_THR: 25, GATE_RANGE: 26, GATE_ATT: 27, GATE_HOLD: 28, GATE_REL: 29,
  DS_ON: 30, DS_FREQ: 31, DS_THR: 32, DS_RATIO: 33,
  COMP_ON: 34, COMP_THR: 35, COMP_RATIO: 36, COMP_ATT: 37, COMP_REL: 38, COMP_KNEE: 39, COMP_MAKEUP: 40,
  SAT_ON: 41, SAT_DRIVE: 42, SAT_MIX: 43,
  DLY_ON: 44, DLY_TIME: 45, DLY_FB: 46, DLY_MIX: 47,
  REV_ON: 48, REV_SIZE: 49, REV_DAMP: 50, REV_MIX: 51, REV_PRE: 52,
  LIM_ON: 53, LIM_CEIL: 54, LIM_REL: 55,
  OUT_GAIN: 56, BYPASS: 57, DC_ON: 58,
} as const;
export const FX_COUNT = 59;
export const EQ_TYPES = ['Peak', 'Low shelf', 'High shelf', 'Low pass', 'High pass', 'Notch', 'Band pass'];

/** Same defaults as ib::fxDefaults (checked against wasm in tests). */
export function fxDefaults(): number[] {
  const p = new Array(FX_COUNT).fill(0);
  p[FX.HP_FREQ] = 80; p[FX.LP_FREQ] = 16000;
  const f = [120, 400, 3000, 8000], t = [1, 0, 0, 2];
  for (let b = 0; b < 4; b++) { const o = FX.EQ1_ON + b * 5; p[o + 1] = t[b]; p[o + 2] = f[b]; p[o + 3] = 0; p[o + 4] = Math.fround(0.9); }
  p[FX.GATE_THR] = -55; p[FX.GATE_RANGE] = -30; p[FX.GATE_ATT] = 1; p[FX.GATE_HOLD] = 40; p[FX.GATE_REL] = 120;
  p[FX.DS_FREQ] = 6500; p[FX.DS_THR] = -30; p[FX.DS_RATIO] = 4;
  p[FX.COMP_THR] = -18; p[FX.COMP_RATIO] = 3; p[FX.COMP_ATT] = 8; p[FX.COMP_REL] = 120; p[FX.COMP_KNEE] = 6; p[FX.COMP_MAKEUP] = 0;
  p[FX.SAT_DRIVE] = 6; p[FX.SAT_MIX] = 0.5;
  p[FX.DLY_TIME] = 250; p[FX.DLY_FB] = Math.fround(0.3); p[FX.DLY_MIX] = Math.fround(0.2);
  p[FX.REV_SIZE] = 0.5; p[FX.REV_DAMP] = Math.fround(0.4); p[FX.REV_MIX] = Math.fround(0.18); p[FX.REV_PRE] = 12;
  p[FX.LIM_CEIL] = -1; p[FX.LIM_REL] = 80;
  return p;
}

export interface FxPreset { id: string; name: string; nameUa: string; set: Partial<Record<keyof typeof FX, number>> }

// Starting points only; parameters are real and audible but not tuned on a
// reference corpus. Each preset starts from defaults (all modules off).
export const FX_PRESETS: FxPreset[] = [
  { id: 'clean-dialogue', name: 'Clean Dialogue', nameUa: 'Чистий діалог', set: { HP_ON: 1, HP_FREQ: 80, EQ2_ON: 1, EQ2_FREQ: 300, EQ2_GAIN: -2, EQ2_Q: 1, EQ3_ON: 1, EQ3_FREQ: 3500, EQ3_GAIN: 2, EQ3_Q: 0.8, DS_ON: 1, DS_THR: -32, COMP_ON: 1, COMP_THR: -20, COMP_RATIO: 3, COMP_MAKEUP: 3 } },
  { id: 'anime-female', name: 'Anime Female', nameUa: 'Аніме жіночий', set: { HP_ON: 1, HP_FREQ: 120, EQ3_ON: 1, EQ3_FREQ: 4500, EQ3_GAIN: 3, EQ3_Q: 0.7, DS_ON: 1, DS_FREQ: 7500, DS_THR: -30, COMP_ON: 1, COMP_THR: -18, COMP_RATIO: 3.5, COMP_MAKEUP: 3 } },
  { id: 'anime-male', name: 'Anime Male', nameUa: 'Аніме чоловічий', set: { HP_ON: 1, HP_FREQ: 70, EQ1_ON: 1, EQ1_FREQ: 140, EQ1_GAIN: 2, EQ3_ON: 1, EQ3_FREQ: 3000, EQ3_GAIN: 2, COMP_ON: 1, COMP_THR: -18, COMP_RATIO: 3, COMP_MAKEUP: 3, DS_ON: 1, DS_FREQ: 6000 } },
  { id: 'narration', name: 'Narration', nameUa: 'Дикторський', set: { HP_ON: 1, HP_FREQ: 70, EQ1_ON: 1, EQ1_FREQ: 120, EQ1_GAIN: 1.5, EQ4_ON: 1, EQ4_FREQ: 10000, EQ4_GAIN: 2, COMP_ON: 1, COMP_THR: -22, COMP_RATIO: 2.5, COMP_MAKEUP: 4, LIM_ON: 1, LIM_CEIL: -1 } },
  { id: 'podcast', name: 'Podcast', nameUa: 'Подкаст', set: { HP_ON: 1, HP_FREQ: 90, GATE_ON: 1, GATE_THR: -50, GATE_RANGE: -18, DS_ON: 1, COMP_ON: 1, COMP_THR: -20, COMP_RATIO: 4, COMP_MAKEUP: 5, LIM_ON: 1, LIM_CEIL: -1 } },
  { id: 'whisper', name: 'Whisper', nameUa: 'Шепіт', set: { HP_ON: 1, HP_FREQ: 100, DS_ON: 1, DS_THR: -38, DS_RATIO: 6, COMP_ON: 1, COMP_THR: -30, COMP_RATIO: 2, COMP_MAKEUP: 8 } },
  { id: 'scream', name: 'Scream', nameUa: 'Крик', set: { HP_ON: 1, HP_FREQ: 100, EQ3_ON: 1, EQ3_FREQ: 2500, EQ3_GAIN: -3, EQ3_Q: 1.2, COMP_ON: 1, COMP_THR: -12, COMP_RATIO: 6, COMP_ATT: 2, LIM_ON: 1, LIM_CEIL: -2 } },
  { id: 'noisy-room', name: 'Noisy Room', nameUa: 'Шумна кімната', set: { HP_ON: 1, HP_FREQ: 110, GATE_ON: 1, GATE_THR: -45, GATE_RANGE: -20, GATE_REL: 150, COMP_ON: 1, COMP_THR: -20, COMP_RATIO: 3 } },
  { id: 'smartphone-repair', name: 'Smartphone Repair', nameUa: 'Ремонт смартфонного запису', set: { HP_ON: 1, HP_FREQ: 100, EQ2_ON: 1, EQ2_FREQ: 450, EQ2_GAIN: -3, EQ2_Q: 1.2, EQ1_ON: 1, EQ1_FREQ: 150, EQ1_GAIN: 2, EQ4_ON: 1, EQ4_FREQ: 9000, EQ4_GAIN: 1.5, COMP_ON: 1, COMP_RATIO: 2.5 } },
  { id: 'telephone', name: 'Telephone', nameUa: 'Телефон', set: { HP_ON: 1, HP_FREQ: 350, LP_ON: 1, LP_FREQ: 3200, EQ2_ON: 1, EQ2_FREQ: 1500, EQ2_GAIN: 4, SAT_ON: 1, SAT_DRIVE: 10, SAT_MIX: 0.6, COMP_ON: 1, COMP_RATIO: 4 } },
  { id: 'radio', name: 'Radio', nameUa: 'Радіо', set: { HP_ON: 1, HP_FREQ: 250, LP_ON: 1, LP_FREQ: 5000, SAT_ON: 1, SAT_DRIVE: 8, SAT_MIX: 0.5, COMP_ON: 1, COMP_THR: -24, COMP_RATIO: 6, COMP_MAKEUP: 6 } },
  { id: 'megaphone', name: 'Megaphone', nameUa: 'Мегафон', set: { HP_ON: 1, HP_FREQ: 600, LP_ON: 1, LP_FREQ: 4000, EQ2_ON: 1, EQ2_FREQ: 2000, EQ2_GAIN: 8, EQ2_Q: 1.5, SAT_ON: 1, SAT_DRIVE: 18, SAT_MIX: 0.8 } },
  { id: 'helmet', name: 'Helmet', nameUa: 'Шолом', set: { HP_ON: 1, HP_FREQ: 200, LP_ON: 1, LP_FREQ: 7000, EQ2_ON: 1, EQ2_FREQ: 900, EQ2_GAIN: 5, EQ2_Q: 2, REV_ON: 1, REV_SIZE: 0.05, REV_MIX: 0.25, REV_PRE: 0 } },
  { id: 'underwater', name: 'Underwater', nameUa: 'Під водою', set: { LP_ON: 1, LP_FREQ: 1000, EQ1_ON: 1, EQ1_FREQ: 200, EQ1_GAIN: 4, REV_ON: 1, REV_SIZE: 0.6, REV_DAMP: 0.9, REV_MIX: 0.35 } },
  { id: 'indoor', name: 'Indoor Room', nameUa: 'Кімната', set: { REV_ON: 1, REV_SIZE: 0.3, REV_DAMP: 0.5, REV_MIX: 0.15, REV_PRE: 5 } },
  { id: 'hall', name: 'Hall', nameUa: 'Зал', set: { REV_ON: 1, REV_SIZE: 0.85, REV_DAMP: 0.3, REV_MIX: 0.28, REV_PRE: 25 } },
  { id: 'cave', name: 'Cave', nameUa: 'Печера', set: { REV_ON: 1, REV_SIZE: 0.95, REV_DAMP: 0.2, REV_MIX: 0.35, REV_PRE: 40, DLY_ON: 1, DLY_TIME: 180, DLY_FB: 0.25, DLY_MIX: 0.12 } },
  { id: 'cinematic', name: 'Cinematic', nameUa: 'Кінематографічний', set: { HP_ON: 1, HP_FREQ: 60, EQ1_ON: 1, EQ1_FREQ: 110, EQ1_GAIN: 2, COMP_ON: 1, COMP_THR: -20, COMP_RATIO: 2.5, COMP_MAKEUP: 2, REV_ON: 1, REV_SIZE: 0.5, REV_MIX: 0.1 } },
];

export function applyPreset(preset: FxPreset): number[] {
  const p = fxDefaults();
  for (const [k, v] of Object.entries(preset.set)) p[(FX as any)[k]] = v as number;
  return p;
}
