// Display-only RBJ biquad magnitude (mirrors ib::designBiquad); cross-checked
// against the wasm engine response in unit tests.
import { FX } from '../engine/fxparams';

export function designBiquad(type: number, fs: number, f0: number, gainDb: number, q: number) {
  f0 = Math.min(Math.max(f0, 10), fs * 0.49); q = Math.min(Math.max(q, 0.05), 40);
  const A = Math.pow(10, gainDb / 40), w0 = 2 * Math.PI * f0 / fs, cw = Math.cos(w0), sw = Math.sin(w0), al = sw / (2 * q), sA = Math.sqrt(A);
  let b0, b1, b2, a0, a1, a2;
  switch (type) {
    case 1: b0 = A * ((A + 1) - (A - 1) * cw + 2 * sA * al); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - 2 * sA * al); a0 = (A + 1) + (A - 1) * cw + 2 * sA * al; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - 2 * sA * al; break;
    case 2: b0 = A * ((A + 1) + (A - 1) * cw + 2 * sA * al); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - 2 * sA * al); a0 = (A + 1) - (A - 1) * cw + 2 * sA * al; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - 2 * sA * al; break;
    case 3: b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; break;
    case 4: b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; break;
    case 5: b0 = 1; b1 = -2 * cw; b2 = 1; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; break;
    case 6: b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; break;
    default: b0 = 1 + al * A; b1 = -2 * cw; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cw; a2 = 1 - al / A;
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

export function magDb(c: ReturnType<typeof designBiquad>, fs: number, f: number) {
  const w = 2 * Math.PI * f / fs, cw = Math.cos(w), sw = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
  const nr = c.b0 + c.b1 * cw + c.b2 * c2, ni = -(c.b1 * sw + c.b2 * s2);
  const dr = 1 + c.a1 * cw + c.a2 * c2, di = -(c.a1 * sw + c.a2 * s2);
  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di + 1e-30) + 1e-30);
}

/** Combined static response (HP, LP, 4 EQ bands) of an FX parameter block. */
export function chainResponseDb(p: number[], fs: number, f: number): number {
  let db = 0;
  if (p[FX.HP_ON] > 0.5) db += magDb(designBiquad(4, fs, p[FX.HP_FREQ], 0, 0.707), fs, f);
  if (p[FX.LP_ON] > 0.5) db += magDb(designBiquad(3, fs, p[FX.LP_FREQ], 0, 0.707), fs, f);
  for (let b = 0; b < 4; b++) { const o = FX.EQ1_ON + b * 5; if (p[o] > 0.5) db += magDb(designBiquad(p[o + 1], fs, p[o + 2], p[o + 3], p[o + 4]), fs, f); }
  return db;
}
