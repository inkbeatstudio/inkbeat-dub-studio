import { describe, it, expect } from 'vitest';
import { OverallProgress } from '../src/core/progress';

describe('overall progress of a model task', () => {
  it('several model files make one monotonic loading bar (no 0→100 % per file)', () => {
    let t = 0; const p = new OverallProgress(1, () => t);
    const seen: number[] = [];
    p.download('config.json', 1000, 1000); seen.push(p.value());
    p.download('encoder.onnx', 10e6, 40e6); seen.push(p.value());
    p.download('decoder.onnx', 0, 60e6); seen.push(p.value());      // a new big file appears: the bar must not drop
    p.download('decoder.onnx', 60e6, 60e6); p.download('encoder.onnx', 40e6, 40e6); seen.push(p.value());
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
    expect(seen[seen.length - 1]).toBe(1);
  });
  it('loading takes a small share, then work; smooth between reports but never past the next one', () => {
    let t = 0; const p = new OverallProgress(0.12, () => t);
    p.download('m.onnx', 50, 100); expect(p.value()).toBeCloseTo(0.06);
    p.ready(); expect(p.stage).toBe('working');
    t = 2000; const crawl = p.value(); expect(crawl).toBeGreaterThan(0.12); expect(crawl).toBeLessThan(0.2);
    t = 10000; p.work(0.25); const a = p.value(); expect(a).toBeCloseTo(0.12 + 0.88 * 0.25, 2);
    t = 14000; const b = p.value(); expect(b).toBeGreaterThan(a);                 // moves on its own
    t = 60000; const c = p.value(); expect(c).toBeLessThanOrEqual(0.12 + 0.88 * (0.25 + 0.9 * 0.25) + 1e-9);   // capped
    t = 61000; p.work(0.2); expect(p.value()).toBeGreaterThanOrEqual(c);           // never backwards
    p.work(1); expect(p.value()).toBe(1);
  });
});
