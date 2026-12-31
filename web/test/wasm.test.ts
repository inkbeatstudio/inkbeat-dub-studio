import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { IbWasm } from '../src/engine/wasm';
import { fxDefaults, FX, FX_COUNT, FX_PRESETS, applyPreset } from '../src/engine/fxparams';
import { renderProject, encodeVerified, renderBlocks } from '../src/engine/render';
import { buildGraph, applyGraph } from '../src/engine/graph';
import { createProject, MediaAsset } from '../src/core/model';
import * as E from '../src/core/edit';
import { decodeWav } from '../src/core/wav';

let w: IbWasm;
beforeAll(async () => { w = await IbWasm.fromBytes(readFileSync(new URL('../public/ib_engine.wasm', import.meta.url))); });
const sine = (f: number, a: number, n: number, r = 48000) => Float32Array.from({ length: n }, (_, i) => a * Math.sin(2 * Math.PI * f * i / r));

describe('wasm engine (shared C++)', () => {
  it('ABI and parameter layout match TS mirror', () => {
    expect(w.x.ib_fx_param_count()).toBe(FX_COUNT);
    const d = w.fxDefaults();
    expect(d).toEqual(fxDefaults().map(Math.fround));
  });
  it('BS.1770 loudness in wasm matches host test (-23 LUFS)', () => {
    const s = sine(1000, 10 ** (-23 / 20), 48000 * 10);
    const a = w.analyze([s, s], 48000);
    expect(a.integratedLufs).toBeCloseTo(-23, 1);
    expect(a.durationSec).toBeCloseTo(10, 5);
  });
  it('NaN protection survives -ffast-math build', () => {
    const p = fxDefaults(); p[FX.EQ2_ON] = 1; p[FX.COMP_ON] = 1;
    const bad = new Float32Array(1024).fill(NaN);
    const [L] = w.processFx(p, [bad, bad], 48000);
    expect(L.every(Number.isFinite)).toBe(true);
  });
  it('EQ preset changes spectrum measurably (telephone band-limits)', () => {
    const p = applyPreset(FX_PRESETS.find(x => x.id === 'telephone')!);
    const lo = sine(100, 0.3, 48000), mid = sine(1500, 0.3, 48000);
    const pk = (x: Float32Array) => x.slice(24000).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    const lo2 = w.processFx(p, [lo, lo], 48000)[0], mid2 = w.processFx(p, [mid, mid], 48000)[0];
    expect(20 * Math.log10(pk(lo2) / pk(mid2))).toBeLessThan(-12);
  });
  it('peaks + denoise via wasm', () => {
    const x = sine(440, 0.5, 4800);
    const pk = w.peaks(x, 480);
    expect(pk.length).toBe(20);
    expect(Math.max(...pk)).toBeCloseTo(0.5, 2);
    expect(() => w.denoise(new Float32Array(100), 0, 50, 12)).toThrow();
  });
  it('skipping silent stretches gives the same mix as rendering everything (clips far apart, reverb tails kept)', () => {
    const p = createProject('w');
    const t = E.addTrack(p, 'VO');
    const m: MediaAsset = { id: 'm1', name: 'a', kind: 'audio', mime: 'audio/wav', size: 0, sampleRate: 48000, channels: 1, frames: 48000, durationSec: 1, source: 'fixture', createdAt: '' };
    E.addMedia(p, m);
    const pcm = new Float32Array(48000).map((_, i) => 0.4 * Math.sin(i * 0.05));
    for (const st of [48000 * 3, 48000 * 40, 48000 * 41]) E.addClip(p, { trackId: t.id, mediaId: 'm1', name: 'c', start: st, srcOffset: 0, length: 48000, gainDb: 0, fadeIn: 0, fadeOut: 0, muted: false });
    const end = 48000 * 70;
    const skipped: Float32Array[] = [];
    for (const b of renderBlocks(w, p, () => [pcm], 0, end)) skipped.push(b.channels[0]);
    const full = renderProject(w, p, () => [pcm], 0, end).channels[0];
    const s2 = new Float32Array(end); let o = 0; for (const b of skipped) { s2.set(b, o); o += b.length; }
    let d = 0; for (let i = 0; i < end; i++) d = Math.max(d, Math.abs(s2[i] - full[i]));
    expect(d).toBeLessThan(1e-6);
  });
  it('renders a project: sample-accurate clip, gain, export WAV verified', () => {
    const p = createProject('w');
    const t = E.addTrack(p, 'VO');
    const m: MediaAsset = { id: 'm1', name: 'a', kind: 'audio', mime: 'audio/wav', size: 0, sampleRate: 48000, channels: 1, frames: 4800, durationSec: 0.1, source: 'fixture', createdAt: '' };
    E.addMedia(p, m);
    E.addClip(p, { trackId: t.id, mediaId: 'm1', name: 'c', start: 1000, srcOffset: 0, length: 4800, gainDb: -6.0206, fadeIn: 0, fadeOut: 0, muted: false });
    const pcm = new Float32Array(4800).fill(0.5);
    const r = renderProject(w, p, id => (id === 'm1' ? [pcm] : undefined), 0, 10000);
    expect(r.frames).toBe(10000);
    expect(r.channels[0][999]).toBe(0);
    expect(r.channels[0][1000]).toBeCloseTo(0.25, 4);
    expect(r.channels[1][5799]).toBeCloseTo(0.25, 4);
    expect(r.channels[0][5800]).toBe(0);
    const f = encodeVerified(r.channels, 48000, 'pcm24', 0);
    expect(f.verified).toBe(true);
    const d = decodeWav(f.bytes);
    expect(d.channels[0].length).toBe(10000);
    const t2 = E.addTrack(p, 'Other');
    E.addClip(p, { trackId: t2.id, mediaId: 'm1', name: 'c2', start: 0, srcOffset: 0, length: 4800, gainDb: 0, fadeIn: 0, fadeOut: 0, muted: false });
    const stem = renderProject(w, p, () => [pcm], 0, 10000, { soloTrackId: t.id });
    expect(stem.channels[0][500]).toBe(0);
    expect(stem.channels[0][2000]).toBeCloseTo(0.25, 4);
  });
  it('preview == export: block-wise render through graph equals offline render', () => {
    const p = createProject('w');
    const t = E.addTrack(p, 'VO');
    t.fx = applyPreset(FX_PRESETS.find(x => x.id === 'cave')!);
    E.addMedia(p, { id: 'm', name: 'a', kind: 'audio', mime: '', size: 0, sampleRate: 48000, channels: 1, frames: 24000, durationSec: 0.5, source: 'fixture', createdAt: '' });
    E.addClip(p, { trackId: t.id, mediaId: 'm', name: 'c', start: 300, srcOffset: 0, length: 24000, gainDb: 0, fadeIn: 100, fadeOut: 100, muted: false });
    const pcm = sine(330, 0.4, 24000);
    const off = renderProject(w, p, () => [pcm], 0, 30000);
    const eng = w.createEngine(48000, 128);
    const b = eng.loadBuffer([pcm]);
    applyGraph(eng, buildGraph(p), () => b);
    const L = new Float32Array(30000), Rr = new Float32Array(30000);
    for (let pos = 0; pos < 30000; pos += 128) { const n = Math.min(128, 30000 - pos); eng.renderInto(pos, L.subarray(pos, pos + n), Rr.subarray(pos, pos + n)); }
    eng.destroy();
    let diff = 0; for (let i = 0; i < 30000; i++) diff = Math.max(diff, Math.abs(L[i] - off.channels[0][i]));
    expect(diff).toBeLessThan(1e-6);
    expect(off.analysis.peakDb).toBeGreaterThan(-20);
  });
  it('engine memory is reclaimed (no leak across renders)', () => {
    const p = createProject('w'); const t = E.addTrack(p, 'VO');
    E.addMedia(p, { id: 'm', name: 'a', kind: 'audio', mime: '', size: 0, sampleRate: 48000, channels: 1, frames: 48000, durationSec: 1, source: 'fixture', createdAt: '' });
    E.addClip(p, { trackId: t.id, mediaId: 'm', name: 'c', start: 0, srcOffset: 0, length: 48000, gainDb: 0, fadeIn: 0, fadeOut: 0, muted: false });
    const pcm = sine(200, 0.2, 48000);
    renderProject(w, p, () => [pcm], 0, 48000);
    const used = w.x.ib_heap_used();
    for (let i = 0; i < 10; i++) renderProject(w, p, () => [pcm], 0, 48000);
    expect(w.x.ib_heap_used()).toBe(used);
  });
});

import { chainResponseDb } from '../src/core/biquad';
describe('EQ display curve', () => {
  it('TS display response equals wasm engine response', () => {
    const fx = applyPreset(FX_PRESETS.find(x => x.id === 'smartphone-repair')!);
    const eng = w.createEngine(48000, 128);
    eng.setFx(0, fx);
    for (const f of [30, 100, 450, 1000, 3000, 9000, 15000]) expect(chainResponseDb(eng.getFx(0), 48000, f)).toBeCloseTo(eng.responseDb(0, f), 3);
    eng.destroy();
  });
});

describe('automation + ducking', () => {
  it('ducking points dip under dialogue and the engine applies them', () => {
    const p = createProject('d');
    const orig = E.addTrack(p, 'Original', 'original');
    const dlg = E.addTrack(p, 'Aki / VO', 'dialogue');
    E.addMedia(p, { id: 'o', name: 'o', kind: 'audio', mime: '', size: 0, sampleRate: 48000, channels: 1, frames: 48000 * 4, durationSec: 4, source: 'fixture', createdAt: '' });
    E.addMedia(p, { id: 'v', name: 'v', kind: 'audio', mime: '', size: 0, sampleRate: 48000, channels: 1, frames: 48000, durationSec: 1, source: 'fixture', createdAt: '' });
    E.addClip(p, { trackId: orig.id, mediaId: 'o', name: 'o', start: 0, srcOffset: 0, length: 48000 * 4, gainDb: 0, fadeIn: 0, fadeOut: 0, muted: false });
    E.addClip(p, { trackId: dlg.id, mediaId: 'v', name: 'v', start: 96000, srcOffset: 0, length: 48000, gainDb: 0, fadeIn: 0, fadeOut: 0, muted: true });
    expect(E.duckingPoints(p, orig.id)).toEqual([]);
    p.clips[1].muted = false;
    const pts = E.duckingPoints(p, orig.id, { depthDb: -12, attackMs: 100, releaseMs: 200, padMs: 0 });
    expect(pts).toEqual([{ pos: 91200, db: 0 }, { pos: 96000, db: -12 }, { pos: 144000, db: -12 }, { pos: 153600, db: 0 }]);
    E.setAutomation(p, orig.id, pts);
    const ones = new Float32Array(48000 * 4).fill(0.5);
    const r = renderProject(w, p, id => (id === 'o' ? [ones] : [new Float32Array(48000)]), 0, 48000 * 4, { soloTrackId: orig.id });
    expect(r.channels[0][48000]).toBeCloseTo(0.5, 4);
    expect(r.channels[0][120000]).toBeCloseTo(0.5 * 10 ** (-12 / 20), 4);
    expect(r.channels[0][170000]).toBeCloseTo(0.5, 4);
  });
});

describe('ABI v5: buses + restoration via wasm', () => {
  it('track send feeds the reverb bus; stems exclude buses', () => {
    const p = createProject('b');
    const t = E.addTrack(p, 'VO', 'dialogue');
    E.addMedia(p, { id: 'i', name: 'i', kind: 'audio', mime: '', size: 0, sampleRate: 48000, channels: 1, frames: 100, durationSec: 0, source: 'fixture', createdAt: '' });
    E.addClip(p, { trackId: t.id, mediaId: 'i', name: 'i', start: 1000, srcOffset: 0, length: 100, gainDb: 0, fadeIn: 0, fadeOut: 0, muted: false });
    const imp = new Float32Array(100); imp[0] = 1;
    const tail = (r: ReturnType<typeof renderProject>) => r.channels[0].slice(3000, 30000).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(tail(renderProject(w, p, () => [imp], 0, 48000))).toBe(0);
    t.sends = [0, -120];
    expect(tail(renderProject(w, p, () => [imp], 0, 48000))).toBeGreaterThan(1e-4);
    expect(tail(renderProject(w, p, () => [imp], 0, 48000, { soloTrackId: t.id }))).toBe(0);
  });
  it('dehum / declick / stretch / pitch / spectrogram bindings', () => {
    const n = 48000;
    const hum = Float32Array.from({ length: 2 * n }, (_, i) => 0.3 * Math.sin(2 * Math.PI * 60 * i / 48000));
    const d = w.dehum(hum, 48000, 60);
    expect(d.notches).toBe(8);
    expect(d.out.slice(72000).reduce((m, v) => Math.max(m, Math.abs(v)), 0)).toBeLessThan(0.01);
    const s = sine(440, 0.3, n); s[5000] += 0.9;
    expect(w.declick(s).clicks).toBe(1);
    expect(w.timeStretch(sine(440, 0.3, n), 52800).length).toBe(52800);
    expect(w.pitchShift(sine(440, 0.3, n), 2).length).toBe(n);
    const sp = w.spectrogram(sine(1500, 0.5, n), 1024, 100);
    expect(sp.frames).toBe(100); expect(sp.bins).toBe(512);
  });
  it('migrates schema 3 -> 4 with default buses and sends', async () => {
    const { migrateProject } = await import('../src/core/model');
    const v3 = { schema: 3, id: 'x', name: 'y', tracks: [{ id: 't', name: 'A', fx: [] }] };
    const p = migrateProject(v3);
    expect(p.schema).toBe(4); expect(p.buses.length).toBe(2); expect(p.tracks[0].sends).toEqual([-120, -120]);
  });
});

describe('match EQ + dereverb bindings', () => {
  it('runs through wasm and validates input length', () => {
    const n = 48000;
    const noise = (seed: number) => { let s = seed; return Float32Array.from({ length: n }, () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5) * 0.5); };
    const r = w.matchEq(noise(3), noise(7), 48000, 12);
    expect(r.out.length).toBe(n); expect(r.curveDb.length).toBe(2049);
    expect(Math.max(...Array.from(r.curveDb).map(Math.abs))).toBeLessThanOrEqual(12.0001);
    expect(() => w.matchEq(new Float32Array(100), noise(1), 48000)).toThrow();
    expect(w.dereverb(noise(5), 48000, 0.8, 12).length).toBe(n);
  });
});
