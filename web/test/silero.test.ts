import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import * as ort from 'onnxruntime-web';
import { SileroVad, regionsFromProbabilities } from '../src/core/silero';
import { resampleTo } from '../src/core/resample';
import { decodeWav } from '../src/core/wav';
import { detectSpeech } from '../src/core/vad';
import { splitFrames } from '../src/app/analysisClient';

// Ground truth of tests/e2e/fixtures/speech_two_voices.wav (espeak-ng phrases + a 3 s chord "music").
const TRUTH = [[1.0, 4.18], [5.18, 7.49], [12.49, 14.6], [15.6, 17.71]];
const MUSIC = [8.49, 11.49];
let audio: Float32Array; let vad: SileroVad;

beforeAll(async () => {
  (ort as any).env.wasm.numThreads = 1;
  audio = decodeWav(readFileSync(new URL('../../tests/e2e/fixtures/speech_two_voices.wav', import.meta.url))).channels[0];
  vad = await SileroVad.create(ort as any, readFileSync(new URL('../public/models/silero_vad_v5.onnx', import.meta.url)));
}, 60000);

describe('Silero VAD v5 (real model, onnxruntime-web)', () => {
  it('resampler preserves duration and removes aliasing', () => {
    const x = Float32Array.from({ length: 48000 }, (_, i) => Math.sin(2 * Math.PI * 12000 * i / 48000));
    const y = resampleTo(x, 48000, 16000);
    expect(y.length).toBe(16000);
    expect(Math.max(...y.slice(200, 15800).map(Math.abs))).toBeLessThan(0.02);   // 12 kHz cannot exist at 16 kHz
  });
  it('finds the 4 spoken phrases and rejects the music chord', async () => {
    const probs = await vad.probabilities(resampleTo(audio, 48000, 16000));
    const regs = regionsFromProbabilities(probs, 48000).map(r => [r.start / 48000, r.end / 48000]);
    expect(regs.length).toBe(4);
    regs.forEach(([a, b], i) => { expect(Math.abs(a - TRUTH[i][0])).toBeLessThan(0.3); expect(Math.abs(b - TRUTH[i][1])).toBeLessThan(0.4); });
    const musicFrames = probs.slice(Math.round(MUSIC[0] * 31.25), Math.round(MUSIC[1] * 31.25));
    expect(Math.max(...musicFrames)).toBeLessThan(0.5);
  }, 60000);
  it('parallel chunks meeting in a pause give the same speech regions as one long pass', async () => {
    const x16 = resampleTo(audio, 48000, 16000);
    const whole = await vad.probabilities(x16);
    const frames = whole.length, warm = 62;
    const ranges = splitFrames(frames, 3, x16, 60);
    expect(ranges.length).toBe(3);
    const merged = new Float32Array(frames);
    for (const [f0, f1] of ranges) {
      const w0 = Math.max(0, f0 - warm);
      const p = await vad.probabilities(x16.slice(w0 * 512, f1 * 512), undefined, undefined, f0 - w0);
      merged.set(p.subarray(0, f1 - f0), f0);
    }
    const a = regionsFromProbabilities(merged, 16000), b = regionsFromProbabilities(whole, 16000);
    expect(a.length).toBe(b.length);
    a.forEach((r, i) => { expect(Math.abs(r.start - b[i].start) / 16000).toBeLessThan(0.1); expect(Math.abs(r.end - b[i].end) / 16000).toBeLessThan(0.1); });
  }, 60000);
  it('energy VAD (fallback) mistakes the chord for speech — documents why the model helps', () => {
    const regs = detectSpeech(audio, 48000);
    expect(regs.some(r => r.start / 48000 < MUSIC[1] && r.end / 48000 > MUSIC[0])).toBe(true);
  });
});
