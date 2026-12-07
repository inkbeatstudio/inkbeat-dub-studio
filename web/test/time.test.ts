import { describe, it, expect } from 'vitest';
import { FPS, framesToTimecode, timecodeToFrames, samplesToTimecode, timecodeToSamples, samplesToFrame, frameToSamples, formatClock } from '../src/core/time';

describe('timecode', () => {
  it('formats integer rates', () => {
    expect(samplesToTimecode(48000 * 3661 + 24000, 48000, FPS['25'])).toBe('01:01:01:12');
    expect(framesToTimecode(0, FPS['24'])).toBe('00:00:00:00');
  });
  it('drop-frame 29.97 skips frames 0,1 except every 10th minute', () => {
    const f = FPS['29.97df'];
    expect(framesToTimecode(1799, f)).toBe('00:00:59;29');
    expect(framesToTimecode(1800, f)).toBe('00:01:00;02');
    expect(framesToTimecode(17982, f)).toBe('00:10:00;00');
    expect(timecodeToFrames('00:01:00;02', f)).toBe(1800);
    expect(timecodeToFrames('00:10:00;00', f)).toBe(17982);
    // one hour of DF == 107892 frames
    expect(timecodeToFrames('01:00:00;00', f)).toBe(107892);
  });
  it('roundtrips every frame for 23.976 and 29.97df over 11 minutes', () => {
    for (const id of ['23.976', '29.97df', '59.94'] as const) {
      const f = FPS[id];
      for (let fr = 0; fr < 20000; fr += 7) expect(timecodeToFrames(framesToTimecode(fr, f), f)).toBe(fr);
    }
  });
  it('sample <-> frame mapping is consistent (NTSC rates)', () => {
    const f = FPS['23.976'];
    for (let fr = 0; fr < 5000; fr += 13) {
      const s = frameToSamples(fr, 48000, f);
      expect(samplesToFrame(s, 48000, f)).toBe(fr);
      expect(samplesToFrame(s - 1, 48000, f)).toBe(fr - 1);
    }
    expect(frameToSamples(1, 48000, f)).toBe(2002); // 48000*1001/24000
  });
  it('timecode to samples and validation', () => {
    expect(timecodeToSamples('00:00:01:00', 48000, FPS['25'])).toBe(48000);
    expect(() => timecodeToFrames('00:00:00:30', FPS['25'])).toThrow();
    expect(() => timecodeToFrames('garbage', FPS['25'])).toThrow();
    expect(formatClock(48000 * 62.5, 48000)).toBe('01:02.500');
  });
});
