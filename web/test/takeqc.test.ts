import { describe, it, expect } from 'vitest';
import { assessTake, bestTake, lengthCheck, speakSeconds, syllables } from '../src/core/takeqc';

const R = 48000;
/** clip: `pre` s of room noise, then speech-like tone burst of `len` s at `amp`, then `post` s noise */
function take(pre: number, len: number, post: number, amp = 0.3, noise = 0.0005) {
  const n = Math.round((pre + len + post) * R), x = new Float32Array(n);
  let seed = 1; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
  for (let i = 0; i < n; i++) {
    const t = i / R, inSpeech = t >= pre && t < pre + len;
    x[i] = noise * rnd() + (inSpeech ? amp * Math.sin(2 * Math.PI * 180 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t)) : 0);
  }
  return x;
}

describe('take quality', () => {
  it('a clean take that fits the cue scores high with no issues', () => {
    const q = assessTake(take(1.5, 2, 0.5), R, 1.5 * R, 2 * R);
    expect(q.issues).toEqual([]);
    expect(q.score).toBe(100);
    expect(Math.abs(q.speechStart / R - 1.5)).toBeLessThan(0.05);
  });
  it('flags late start, overrun, quiet and noisy takes', () => {
    const late = assessTake(take(2.2, 2, 1), R, 1.5 * R, 2 * R);
    expect(late.issues.map(i => i.code)).toContain('late');
    const long = assessTake(take(1.5, 3, 0.5), R, 1.5 * R, 2 * R);
    expect(long.issues.map(i => i.code)).toContain('long');
    const quiet = assessTake(take(1.5, 2, 0.5, 0.008, 0.00005), R, 1.5 * R, 2 * R);
    expect(quiet.issues.map(i => i.code)).toContain('quiet');
    const noisy = assessTake(take(1.5, 2, 0.5, 0.1, 0.05), R, 1.5 * R, 2 * R);
    expect(noisy.issues.map(i => i.code)).toContain('noise');
    expect(Math.max(late.score, long.score, quiet.score, noisy.score)).toBeLessThan(90);
  });
  it('detects speech cut at the start and silent takes', () => {
    expect(assessTake(take(0, 2, 0.5), R, 0, 2 * R).issues.map(i => i.code)).toContain('cutStart');
    expect(assessTake(take(1, 0, 1, 0), R, R, R).issues[0].code).toBe('silent');
  });
  it('picks the best take, newer wins a tie', () => {
    const t = [{ id: 'a', number: 1, qc: { score: 80 } }, { id: 'b', number: 2, qc: { score: 95 } }, { id: 'c', number: 3, qc: { score: 95 } }, { id: 'd', number: 4 }];
    expect(bestTake(t)?.id).toBe('c');
  });
  it('estimates speaking time and warns about lines that do not fit', () => {
    expect(syllables('Ми ще можемо все змінити.')).toBe(9);
    expect(syllables('We can still change everything.')).toBeGreaterThanOrEqual(7);
    expect(speakSeconds('Ми ще можемо все змінити.')).toBeGreaterThan(1.5);
    expect(lengthCheck('Ми ще можемо все змінити.', 2.5)).toBeNull();
    const w = lengthCheck('Зачекай, я йду з тобою, бо без мене ти точно нічого не встигнеш зробити.', 1.8)!;
    expect(w.ratio).toBeGreaterThan(1.5);
    expect(w.shortenPct).toBeGreaterThan(30);
  });
});
