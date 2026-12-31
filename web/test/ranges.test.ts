import { describe, it, expect } from 'vitest';
import { planRanges, separationWorkers } from '../src/core/parallel';

describe('parallel voice separation plan', () => {
  it('ranges cover the film without gaps, on the codec frame grid, with padding inside the film', () => {
    const r = planRanges(1800, 3, 1024, 48000);
    expect(r.length).toBe(3);
    expect(r[0].from).toBe(0); expect(r[0].base).toBe(0);
    for (let i = 1; i < r.length; i++) {
      expect(r[i].from).toBe(r[i - 1].to);
      expect(Math.abs(r[i].from * 48000 / 1024 - Math.round(r[i].from * 48000 / 1024))).toBeLessThan(1e-6);
      expect(Math.abs(r[i].base * 48000 / 1024 - Math.round(r[i].base * 48000 / 1024))).toBeLessThan(1e-6);
      expect(r[i].base).toBeLessThan(r[i].from);
      expect(r[i - 1].end).toBeGreaterThan(r[i - 1].to);
    }
    expect(r[2].to).toBe(Number.POSITIVE_INFINITY); expect(r[2].end).toBe(1800);
  });
  it('one worker on short films and phones get at most two', () => {
    expect(separationWorkers({ cores: 8, durationSec: 120 })).toBe(1);
    expect(separationWorkers({ cores: 8, durationSec: 1800 })).toBe(3);
    expect(separationWorkers({ cores: 8, durationSec: 1800, memoryGb: 4 })).toBe(1);
    expect(separationWorkers({ cores: 8, durationSec: 1800, mobile: true })).toBe(2);
    expect(separationWorkers({ cores: 4, durationSec: 1800, memoryGb: 8 })).toBe(3);
    expect(separationWorkers({ cores: 2, durationSec: 1800 })).toBe(2);
  });
});
