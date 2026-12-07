import { describe, it, expect } from 'vitest';
import { clusterEmbeddings, applyTexts, cleanTranscript } from '../src/core/mlcore';
import { createProject } from '../src/core/model';
import * as E from '../src/core/edit';

const near = (base: number[], seed: number) => { let s = seed; return base.map(v => v + (((s = (s * 16807) % 2147483647) / 2147483647) - 0.5) * 0.1); };
describe('ML helpers (no model needed)', () => {
  it('clusters embeddings by direction and picks k', () => {
    const A = [1, 0, 0, 0.2], B = [0, 1, 0.1, 0], C = [0, 0, 1, 1];
    const v = [near(A, 1), near(B, 2), near(A, 3), near(C, 4), near(B, 5), near(C, 6), near(A, 7).map(x => x * 5)];
    const r = clusterEmbeddings(v);
    expect(r.k).toBe(3);
    expect(r.labels[0]).toBe(r.labels[2]); expect(r.labels[0]).toBe(r.labels[6]);   // scale-invariant (cosine)
    expect(r.labels[1]).toBe(r.labels[4]); expect(r.labels[3]).toBe(r.labels[5]);
    expect(new Set(r.labels).size).toBe(3);
    expect(clusterEmbeddings([near(A, 1), near(A, 2), near(A, 3)]).k).toBe(1);
  });
  it('applies ASR/MT text only to empty fields and tags provenance', () => {
    const p = createProject('m');
    const a = E.addCue(p, 0, 10), b = E.addCue(p, 20, 30, { original: 'typed by user' });
    expect(applyTexts(p, [{ cueId: a.id, text: ' Hello ' }, { cueId: b.id, text: 'asr' }], 'original', 'ASR')).toBe(1);
    expect(p.cues[0].original).toBe('Hello'); expect(p.cues[0].notes).toBe('ASR');
    expect(p.cues[1].original).toBe('typed by user');
  });
  it('drops typical Whisper hallucinations', () => {
    expect(cleanTranscript(' [Music] ')).toBe('');
    expect(cleanTranscript('Thank you for watching.')).toBe('');
    expect(cleanTranscript('  We can  still go. ')).toBe('We can still go.');
  });
});
