import { describe, it, expect } from 'vitest';
import { classify, TIER_PLAN } from '../src/app/device';
describe('device tiers', () => {
  it('classifies typical devices', () => {
    expect(classify({ memoryGb: 4, cores: 8, mobile: true }).tier).toBe('lite');
    expect(classify({ memoryGb: 8, cores: 8, mobile: true }).tier).toBe('standard');
    expect(classify({ memoryGb: 8, cores: 4, mobile: false }).tier).toBe('standard');   // e.g. 8 GB laptop, 4 threads
    expect(classify({ memoryGb: 8, cores: 12, mobile: false }).tier).toBe('pro');
    expect(classify({ cores: 2, mobile: true }).tier).toBe('lite');
    expect(TIER_PLAN.lite.asrModel).toBeNull();
  });
});

import { analysisWorkers } from '../src/app/device';
import { splitFrames } from '../src/app/analysisClient';
describe('parallel analysis plan', () => {
  it('uses more workers only for long audio and leaves a core free', () => {
    expect(analysisWorkers(30, 8, 'pro')).toBe(1);
    expect(analysisWorkers(600, 8, 'pro')).toBe(6);
    expect(analysisWorkers(600, 4, 'standard')).toBe(3);
    expect(analysisWorkers(600, 2, 'standard')).toBe(1);
    expect(analysisWorkers(3600, 8, 'lite')).toBe(2);
  });
  it('splits frames into contiguous non-empty ranges', () => {
    const r = splitFrames(1001, 3);
    expect(r[0][0]).toBe(0); expect(r[2][1]).toBe(1001);
    for (let i = 1; i < r.length; i++) expect(r[i][0]).toBe(r[i - 1][1]);
    expect(splitFrames(2, 5).length).toBe(2);
  });
});
