import { describe, it, expect } from 'vitest';
import { voiceFeatures, clusterSpeakers, alignCuesToSpeech, lengthBudget, countSyllables, detectSceneCuts } from '../src/core/autoanalysis';

const R = 16000;
const voice = (f0: number, sec: number, seed = 1) => {
  let s = seed; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5);
  return Float32Array.from({ length: Math.round(sec * R) }, (_, i) => {
    const t = i / R, vib = 1 + 0.01 * Math.sin(2 * Math.PI * 5 * t);
    // harmonic-rich "voice": fundamental + 3 harmonics + a little noise
    return 0.3 * (Math.sin(2 * Math.PI * f0 * vib * t) + 0.5 * Math.sin(4 * Math.PI * f0 * vib * t) + 0.3 * Math.sin(6 * Math.PI * f0 * vib * t)) + 0.01 * rnd();
  });
};

describe('voice features + speaker clustering', () => {
  it('estimates pitch within 3%', () => {
    for (const f0 of [110, 220, 330]) expect(Math.abs(voiceFeatures(voice(f0, 1), R).pitchHz - f0) / f0).toBeLessThan(0.03);
    expect(voiceFeatures(new Float32Array(R), R).pitchHz).toBe(0);
  });
  it('separates two voices and orders labels by pitch; unvoiced -> -1', () => {
    const feats = [voice(120, 0.8, 1), voice(240, 0.8, 2), voice(125, 0.6, 3), voice(235, 0.7, 4), new Float32Array(R)].map(x => voiceFeatures(x, R));
    const r = clusterSpeakers(feats);
    expect(r.k).toBe(2);
    expect(r.labels).toEqual([0, 1, 0, 1, -1]);
    expect(r.silhouette).toBeGreaterThan(0.7);
    const one = clusterSpeakers([voice(200, 0.5, 1), voice(204, 0.5, 2), voice(198, 0.5, 3)].map(x => voiceFeatures(x, R)));
    expect(one.k).toBe(1);
    expect(clusterSpeakers(feats, 3).k).toBe(3);
  });
});

describe('alignment, budgets, scene cuts', () => {
  it('snaps cues to speech within tolerance only', () => {
    const regions = [{ start: 1000, end: 5000, confidence: 0.9, meanDb: -20 }, { start: 9000, end: 12000, confidence: 0.9, meanDb: -20 }];
    const r = alignCuesToSpeech([{ start: 1300, end: 4800 }, { start: 6000, end: 12500 }, { start: 20000, end: 21000 }], regions, 500);
    expect(r[0]).toEqual({ start: 1000, end: 5000, shiftStart: -300, shiftEnd: 200, matched: true });
    expect(r[1].start).toBe(6000); expect(r[1].end).toBe(12000);
    expect(r[2].matched).toBe(false);
    const keep = alignCuesToSpeech([{ start: 1050, end: 4800 }], regions, 500, 100);
    expect(keep[0]).toEqual({ start: 1050, end: 5000, shiftStart: 0, shiftEnd: 200, matched: true });
  });
  it('length budget flags long / short translations', () => {
    expect(countSyllables('Привіт, світе')).toBe(4);
    expect(lengthBudget(2, 'We can still change everything.', 'Ми ще можемо все змінити.').status).toBe('ok');
    expect(lengthBudget(1, 'Hi there', 'Привіт, як твої справи сьогодні ввечері?').status).toBe('long');
    expect(lengthBudget(3, 'Now everything depends on us.', 'Так.').status).toBe('short');
    expect(lengthBudget(2, 'x', '').status).toBe('empty');
  });
  it('detects hard cuts in frame signatures', () => {
    const sig = (v: number) => new Float32Array(48).fill(v);
    const sigs = [...Array(20).fill(0).map(() => sig(0.2)), ...Array(20).fill(0).map(() => sig(0.8)), ...Array(20).fill(0).map(() => sig(0.4))];
    const times = sigs.map((_, i) => i / 4);
    expect(detectSceneCuts(sigs, times)).toEqual([5, 10]);
  });
});
