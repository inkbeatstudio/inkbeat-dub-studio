import { describe, it, expect } from 'vitest';
import { estimateRoom, roomToReverb } from '../src/core/room';

const R = 16000;
/** speech-like bursts (0.8 s) convolved with an exponentially decaying noise tail of a given T60 */
function scene(t60: number | null, wet = 0.4) {
  const n = R * 12, x = new Float32Array(n), regions: [number, number][] = [];
  let s = 9; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5);
  const ir = t60 ? Float32Array.from({ length: Math.round(R * t60) }, (_, i) => rnd() * Math.exp(-6.91 * i / (R * t60)) * wet * 0.2) : null;
  for (let k = 0; k < 6; k++) {
    const a = Math.round((0.5 + k * 1.9) * R), b = a + Math.round(0.8 * R); regions.push([a, b]);
    for (let i = a; i < b; i++) x[i] += 0.3 * Math.sin(2 * Math.PI * 160 * i / R) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 5 * i / R));
  }
  if (ir) {   // sparse convolution: add the tail after each burst end, energy-matched to the burst
    for (const [, b] of regions) for (let i = 0; i < ir.length && b + i < n; i++) x[b + i] += ir[i] * 3;
  }
  for (let i = 0; i < n; i++) x[i] += 0.0003 * rnd();
  return { x, regions };
}

describe('room match', () => {
  it('estimates the decay time of a reverberant scene', () => {
    for (const t60 of [0.5, 1.2]) {
      const { x, regions } = scene(t60);
      const r = estimateRoom(x, R, regions)!;
      expect(r).not.toBeNull();
      expect(r.t60).toBeGreaterThan(t60 * 0.6); expect(r.t60).toBeLessThan(t60 * 1.5);
      expect(roomToReverb(r)).not.toBeNull();
    }
  });
  it('leaves a dry scene dry', () => {
    const { x, regions } = scene(null);
    const r = estimateRoom(x, R, regions);
    expect(r === null || roomToReverb(r) === null).toBe(true);
  });
  it('longer rooms give a larger reverb size', () => {
    const a = roomToReverb({ t60: 0.6, tailDb: -12, offsets: 4 })!, b = roomToReverb({ t60: 1.5, tailDb: -12, offsets: 4 })!;
    expect(b.size).toBeGreaterThan(a.size);
    expect(a.mix).toBeLessThanOrEqual(0.25);
  });
});
