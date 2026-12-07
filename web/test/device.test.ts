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
