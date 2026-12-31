import { describe, it, expect } from 'vitest';
import { packItems, buildWindow, assignChunks } from '../src/core/asrpack';

const R = 16000;
describe('packing short lines for speech recognition', () => {
  it('packs lines with 1 s silence into windows of at most 28 s; long lines stay alone', () => {
    const items = [3, 2, 5, 4, 6, 7, 2, 40].map((s, i) => ({ id: 'c' + i, samples: s * R }));
    const w = packItems(items, R);
    for (const x of w) expect(x.samples / R).toBeLessThanOrEqual(40);
    expect(w.filter(x => x.items.length > 1).every(x => x.samples / R <= 28)).toBe(true);
    expect(w.flatMap(x => x.items.map(i => i.id))).toEqual(items.map(i => i.id));
    expect(w[0].items[0].start).toBe(1); expect(w[0].items[1].start).toBe(5);
    expect(w[w.length - 1].items).toEqual([{ id: 'c7', start: 0, end: 40 }]);
    expect(w.length).toBe(3);
  });
  it('builds the window audio with the lines at their offsets', () => {
    const w = packItems([{ id: 'a', samples: 4 }, { id: 'b', samples: 2 }], 2, 28, 1);
    const pcm = new Map([['a', new Float32Array([1, 1, 1, 1])], ['b', new Float32Array([2, 2])]]);
    expect(Array.from(buildWindow(w[0], pcm, 2))).toEqual([0, 0, 1, 1, 1, 1, 0, 0, 2, 2, 0, 0]);
  });
  it('assigns chunks by time, drops text in silence, marks lines ambiguous when a chunk spans two', () => {
    const w = { samples: 12 * R, items: [{ id: 'a', start: 1, end: 4 }, { id: 'b', start: 5, end: 7 }, { id: 'c', start: 8, end: 11 }] };
    const ok = assignChunks(w, [{ start: 1.1, end: 3.9, text: ' Hello there.' }, { start: 5.0, end: 6.8, text: ' Wait.' }, { start: 8.2, end: null, text: ' Go!' }], 12);
    expect(Object.fromEntries(ok.texts)).toEqual({ a: 'Hello there.', b: 'Wait.', c: 'Go!' });
    expect(ok.ambiguous.size).toBe(0);
    const amb = assignChunks(w, [{ start: 1.2, end: 6.5, text: ' Hello there wait.' }, { start: 8.1, end: 10.9, text: ' Go!' }], 12);
    expect([...amb.ambiguous].sort()).toEqual(['a', 'b']);
    expect(amb.texts.get('c')).toBe('Go!');
    const two = assignChunks(w, [{ start: 1.0, end: 2.4, text: ' Hello' }, { start: 2.4, end: 3.9, text: ' there.' }], 12);
    expect(two.texts.get('a')).toBe('Hello there.');
  });
});

import { defaultAsr, packFor } from '../src/app/ml';
describe('recognition defaults (from the CI measurements)', () => {
  it('base on weak and standard devices, small on powerful; tiny line by line, the others packed', () => {
    expect(defaultAsr('lite')).toBe('whisper-base'); expect(defaultAsr('standard')).toBe('whisper-base'); expect(defaultAsr('pro')).toBe('whisper-base');
    expect(packFor('whisper-tiny')).toBe(false); expect(packFor('whisper-base')).toBe(true); expect(packFor('whisper-small')).toBe(true);
  });
});

import { audioKey } from '../src/app/ml';
describe('recognition cache key', () => {
  it('same audio → same key; different audio or length → different key', () => {
    const a = new Float32Array(32000).map((_, i) => Math.sin(i / 7) * 0.3);
    const b = a.slice(); b[16001] += 0.2;
    expect(audioKey(a)).toBe(audioKey(a.slice()));
    expect(audioKey(a)).not.toBe(audioKey(a.subarray(0, 31000)));
    expect(audioKey(a)).not.toBe(audioKey(b.map((x, i) => i % 8 === 0 ? x + 0.1 : x)));
  });
});

import { trimToSpeech } from '../src/core/asrpack';
describe('trimming lines to speech', () => {
  const R = 16000;
  const tone = (sec: number, amp: number) => Float32Array.from({ length: sec * R }, (_, i) => amp * Math.sin(i * 0.2));
  const cat = (...xs: Float32Array[]) => { const o = new Float32Array(xs.reduce((n, x) => n + x.length, 0)); let k = 0; for (const x of xs) { o.set(x, k); k += x.length; } return o; };
  it('cuts long silence around speech, keeps 0.25 s', () => {
    const y = trimToSpeech(cat(tone(2, 0.0002), tone(1, 0.3), tone(3, 0.0002)), R)!;
    expect(y.length / R).toBeGreaterThan(1.4); expect(y.length / R).toBeLessThan(1.6);
  });
  it('no speech or a single click → null; full-length speech is returned as is', () => {
    expect(trimToSpeech(tone(2, 0.00005), R)).toBeNull();
    const click = tone(2, 0); click[16000] = 0.9;
    expect(trimToSpeech(click, R)).toBeNull();
    const sp = tone(2, 0.3); expect(trimToSpeech(sp, R)).toBe(sp);
  });
});
