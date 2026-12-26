import { describe, it, expect } from 'vitest';
import { mergePass, valueAt, thin, AutoPt, PAN_LANE } from '../src/core/autowrite';

const R = 1000; // 1 sample = 1 ms keeps the arithmetic readable
const ramp = (from: number, to: number, a: number, b: number, n = 20): AutoPt[] => Array.from({ length: n + 1 }, (_, i) => ({ pos: from + (to - from) * i / n, db: a + (b - a) * i / n }));

describe('automation write', () => {
  it('valueAt interpolates and holds the ends', () => {
    const c = [{ pos: 100, db: 0 }, { pos: 200, db: -10 }];
    expect(valueAt([], 50)).toBe(0);
    expect(valueAt(c, 0)).toBe(0); expect(valueAt(c, 150)).toBe(-5); expect(valueAt(c, 900)).toBe(-10);
  });
  it('thin keeps changes ≥ 0.25 dB and the last point', () => {
    const t = thin([{ pos: 0, db: 0 }, { pos: 1, db: -0.1 }, { pos: 2, db: -0.3 }, { pos: 3, db: -0.35 }]);
    expect(t.map(p => p.pos)).toEqual([0, 2, 3]);
  });
  it('touch replaces only the touched span and returns to the old curve', () => {
    const base = [{ pos: 0, db: -6 }, { pos: 5000, db: -6 }];
    const out = mergePass(base, { mode: 'touch', start: 0, end: 5000, startDb: 0, segments: [ramp(1000, 2000, -6, -12)] }, R);
    expect(valueAt(out, 500)).toBe(-6);
    expect(valueAt(out, 1500)).toBeCloseTo(-9, 0);
    expect(valueAt(out, 2000)).toBe(-12);
    expect(valueAt(out, 2050)).toBe(-6);   // 50 ms return
    expect(valueAt(out, 4000)).toBe(-6);
    expect(out.some(p => p.pos === 5000)).toBe(true); // untouched base point kept
  });
  it('latch holds the last value until playback stops', () => {
    const out = mergePass([], { mode: 'latch', start: 0, end: 6000, startDb: 0, segments: [ramp(1000, 1500, 0, -8)] }, R);
    expect(valueAt(out, 500)).toBe(0);
    expect(valueAt(out, 4000)).toBe(-8);
    expect(valueAt(out, 6000)).toBe(-8);
    expect(valueAt(out, 6050)).toBe(0);
  });
  it('write overwrites the whole pass, starting from the fader value at playback start', () => {
    const base = [{ pos: 0, db: -3 }, { pos: 3000, db: -20 }, { pos: 9000, db: -3 }];
    const out = mergePass(base, { mode: 'write', start: 1000, end: 7000, startDb: -2, segments: [ramp(4000, 4200, -2, -5)] }, R);
    expect(valueAt(out, 2500)).toBe(-2);       // the -20 dip at 3000 was overwritten
    expect(out.some(p => p.pos === 3000)).toBe(false);
    expect(valueAt(out, 6000)).toBe(-5);
    expect(valueAt(out, 9000)).toBe(-3);
    expect(valueAt(out, 500)).toBeLessThan(-2.5); // before the pass: base curve
  });
  it('several touches in one pass, values are clamped, all-zero result clears', () => {
    const out = mergePass([], { mode: 'touch', start: 0, end: 9000, startDb: 0, segments: [ramp(1000, 1200, 0, -40), ramp(5000, 5200, 0, 20)] }, R);
    expect(Math.min(...out.map(p => p.db))).toBe(-24);
    expect(Math.max(...out.map(p => p.db))).toBe(6);
    expect(mergePass([], { mode: 'touch', start: 0, end: 10, startDb: 0, segments: [[{ pos: 5, db: 0 }]] }, R)).toEqual([]);
    expect(mergePass([{ pos: 0, db: -3 }], { mode: 'latch', start: 0, end: 10, startDb: 0, segments: [] }, R)).toEqual([{ pos: 0, db: -3 }]);
  });
  it('pan lane: clamps to -1…1, rounds to 0.01 and never clears itself', () => {
    const out = mergePass([{ pos: 0, db: 0.3 }], { mode: 'touch', start: 0, end: 4000, startDb: 0, segments: [ramp(1000, 2000, 0.3, -1.5)] }, R, PAN_LANE);
    expect(valueAt(out, 500)).toBeCloseTo(0.3);
    expect(valueAt(out, 2000)).toBe(-1);
    expect(valueAt(out, 3000)).toBeCloseTo(0.3);
    expect(out.every(p => Math.abs(p.db * 100 - Math.round(p.db * 100)) < 1e-9)).toBe(true);
    const centre = mergePass([], { mode: 'latch', start: 0, end: 100, startDb: 0, segments: [[{ pos: 10, db: 0 }]] }, R, PAN_LANE);
    expect(centre.length).toBeGreaterThan(0);
  });
});
