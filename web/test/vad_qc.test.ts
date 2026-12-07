import { describe, it, expect } from 'vitest';
import { detectSpeech, firstOnset } from '../src/core/vad';
import { runQc } from '../src/core/qc';
import { createProject } from '../src/core/model';
import * as E from '../src/core/edit';

const R = 16000;
function burst(sec: [number, number][], total: number) {
  const x = new Float32Array(total * R);
  let s = 1; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5);
  for (let i = 0; i < x.length; i++) x[i] = 0.001 * rnd();
  for (const [a, b] of sec) for (let i = a * R; i < b * R; i++) x[i] += 0.3 * Math.sin(2 * Math.PI * 300 * i / R) * (0.6 + 0.4 * Math.sin(i / 400));
  return x;
}
describe('vad', () => {
  it('finds speech-like regions with bounded error', () => {
    const r = detectSpeech(burst([[1, 2.5], [4, 4.6]], 6), R, { padMs: 0 });
    expect(r.length).toBe(2);
    expect(Math.abs(r[0].start / R - 1)).toBeLessThan(0.05);
    expect(Math.abs(r[0].end / R - 2.5)).toBeLessThan(0.05);
    expect(Math.abs(r[1].start / R - 4)).toBeLessThan(0.05);
    expect(r[0].confidence).toBeGreaterThan(0.5);
    expect(Math.abs(firstOnset(burst([[0.7, 1.5]], 3), R)! / R - 0.7)).toBeLessThan(0.04);
  });
  it('silence yields nothing; short gaps merge', () => {
    expect(detectSpeech(new Float32Array(R * 2), R)).toEqual([]);
    expect(detectSpeech(burst([[1, 1.5], [1.6, 2]], 3), R).length).toBe(1);
  });
});
describe('qc', () => {
  it('reports missing takes, loudness and true-peak problems', () => {
    const p = createProject('q');
    E.addCue(p, 0, 48000, { original: 'x' });
    const issues = runQc(p, { mix: { integratedLufs: -18, truePeakDb: 0.3, peakDb: 0, lra: 3, clippedSamples: 2, durationSec: 1 }, expectedDurationSec: 2 });
    const cats = issues.map(i => i.category + ':' + i.severity);
    expect(cats).toContain('takes:error');
    expect(cats).toContain('loudness:warning');
    expect(cats).toContain('loudness:error');
    expect(cats).toContain('render:error');
    expect(issues[0].severity).toBe('error');
  });
});
