import { describe, it, expect } from 'vitest';
import { planParallel, splitBalanced } from '../src/core/parallel';
import { assignChunks } from '../src/core/asrpack';

describe('parallel recognition plan', () => {
  it('uses several model copies on multi-core devices, respects memory, keeps one core free', () => {
    expect(planParallel({ cores: 2, isolated: false, modelMb: 80 })).toEqual({ workers: 2, threads: 1 });
    expect(planParallel({ cores: 8, isolated: true, modelMb: 80 })).toEqual({ workers: 2, threads: 3 });
    expect(planParallel({ cores: 8, isolated: false, modelMb: 80 })).toEqual({ workers: 2, threads: 1 });
    expect(planParallel({ cores: 8, isolated: false, modelMb: 250 })).toEqual({ workers: 1, threads: 1 });
    expect(planParallel({ cores: 16, isolated: true, modelMb: 80 })).toEqual({ workers: 2, threads: 4 });
    expect(planParallel({ cores: 4, isolated: true, modelMb: 80 })).toEqual({ workers: 2, threads: 1 });
    expect(planParallel({ cores: 8, isolated: false, memoryGb: 2, modelMb: 250 }).workers).toBe(1);
  });
  it('splits lines into contiguous groups of similar length, order kept', () => {
    const items = [5, 1, 1, 1, 5, 1, 1, 5].map((s, i) => ({ id: i, s }));
    const g = splitBalanced(items, 3, x => x.s);
    expect(g.flat().map(x => x.id)).toEqual(items.map(x => x.id));
    expect(g.length).toBe(3);
    const sums = g.map(x => x.reduce((n, y) => n + y.s, 0));
    expect(Math.max(...sums) - Math.min(...sums)).toBeLessThanOrEqual(5);
    expect(splitBalanced(items, 1, x => x.s)).toEqual([items]);
  });
});

describe('assigning recognised text back to lines (safety)', () => {
  const w = { samples: 12 * 16000, items: [{ id: 'a', start: 1, end: 4 }, { id: 'b', start: 5, end: 7 }] };
  it('the same sentence twice on one line is kept once', () => {
    const r = assignChunks(w, [{ start: 5.0, end: 5.9, text: ' Wait, I am coming.' }, { start: 6.0, end: 6.9, text: ' Wait, I am coming.' }], 12);
    expect(r.texts.get('b')).toBe('Wait, I am coming.');
  });
  it('far more text than a line can hold makes it ambiguous (recognised again alone)', () => {
    const r = assignChunks(w, [{ start: 5.0, end: 6.9, text: ' ' + 'This is a very long sentence that cannot fit into two seconds of speech at all, never. '.repeat(2) }], 12);
    expect(r.ambiguous.has('b')).toBe(true);
  });
});
