import { describe, it, expect } from 'vitest';
import { parseSubtitles, parseSRT, toSRT, toVTT, parseVTT, toASS, parseASS, checkSubtitles, shiftCues, splitCue, mergeCues, searchReplace, toCSV, parseCSV } from '../src/core/subtitles';
import { encodeWav, decodeWav, WavError } from '../src/core/wav';
import { createZip, readZip, ZipError, crc32 } from '../src/core/zip';
import { toRPP, parseRPPItems } from '../src/core/rpp';
import { createProject } from '../src/core/model';
import * as E from '../src/core/edit';

const R = 48000;
const SRT = '\uFEFF1\r\n00:00:01,000 --> 00:00:03,500\r\nПривіт, світе!\r\nДругий рядок\r\n\r\n2\r\n00:00:04.250 --> 00:00:05,000\r\nAKI: Second\r\n\r\n3\r\nbroken line\r\n\r\n4\r\n00:00:09,000 --> 00:00:08,000\r\nbad order\r\n';

describe('subtitles', () => {
  it('parses tolerant SRT and reports bad blocks', () => {
    const r = parseSubtitles(SRT, R);
    expect(r.format).toBe('srt');
    expect(r.cues.length).toBe(2);
    expect(r.cues[0].start).toBe(48000); expect(r.cues[0].end).toBe(168000);
    expect(r.cues[0].text).toBe('Привіт, світе!\nДругий рядок');
    expect(r.cues[1].start).toBe(204000);
    expect(r.errors.length).toBe(2);
    const sp = parseSRT(SRT, R, true);
    expect(sp.cues[1].speaker).toBe('AKI'); expect(sp.cues[1].text).toBe('Second');
  });
  it('SRT roundtrip preserves timing and text', () => {
    const a = parseSRT(SRT, R).cues;
    const b = parseSRT(toSRT(a, R), R).cues;
    expect(b.map(c => [c.start, c.end, c.text])).toEqual(a.map(c => [c.start, c.end, c.text]));
  });
  it('VTT roundtrip with voice tags and escaping', () => {
    const cues = [{ id: '1', start: 48000, end: 96000, text: 'a < b & c', speaker: 'Mei' }];
    const v = toVTT(cues, R);
    expect(v.startsWith('WEBVTT')).toBe(true);
    const back = parseVTT(v.replace(/&lt;/g, '<').replace(/&amp;/g, '&'), R).cues;
    expect(back[0].speaker).toBe('Mei'); expect(back[0].start).toBe(48000); expect(back[0].end).toBe(96000);
  });
  it('ASS export/import keeps timing (centiseconds), names, line breaks; strips override tags', () => {
    const cues = [{ id: '1', start: 48000 * 1.23, end: 48000 * 2.5, text: 'Line one\nline, two', speaker: 'Aki' }];
    const ass = toASS(cues, R);
    expect(ass).toContain('Dialogue: 0,0:00:01.23,0:00:02.50,Default,Aki,');
    const back = parseASS(ass, R);
    expect(back.errors).toEqual([]);
    expect(back.cues[0].text).toBe('Line one\nline, two');
    expect(back.cues[0].speaker).toBe('Aki');
    const tagged = parseASS('[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.00,0:00:01.00,Sign,,0,0,0,,{\\an8\\pos(10,10)}Top\\Nsign', R);
    expect(tagged.cues[0].text).toBe('Top\nsign'); expect(tagged.cues[0].style).toBe('Sign');
  });
  it('checks CPS, overlap, short, line length', () => {
    const issues = checkSubtitles([
      { id: 'a', start: 0, end: 24000, text: 'This line is far too long to be read in half a second' },
      { id: 'b', start: 12000, end: 96000, text: 'ok' },
    ], R);
    const kinds = issues.map(i => i.kind);
    expect(kinds).toContain('cps'); expect(kinds).toContain('overlap'); expect(kinds).toContain('short'); expect(kinds).toContain('long-line');
  });
  it('shift/split/merge/search-replace', () => {
    const c = { id: 'a', start: 48000, end: 144000, text: 'one two three four' };
    expect(shiftCues([c], -96000)[0].start).toBe(0);
    const [x, y] = splitCue(c, 96000)!;
    expect(x.end).toBe(96000); expect(y.start).toBe(96000);
    expect(x.text + ' ' + y.text).toBe('one two three four');
    expect(mergeCues(y, x).text).toBe(`${x.text}\n${y.text}`);
    const sr = searchReplace([c], 'TWO', '2');
    expect(sr.count).toBe(1); expect(sr.cues[0].text).toBe('one 2 three four');
  });
  it('CSV escape roundtrip', () => {
    const rows = [['id', 'text'], ['1', 'Hello, "world"\nline2']];
    expect(parseCSV(toCSV(rows))).toEqual(rows);
  });
});

describe('wav', () => {
  const sig = (n: number) => Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin(i / 10));
  it('24-bit stereo roundtrip with exact frame count and BWF time reference', () => {
    const L = sig(48001), Rr = sig(48001).map(v => -v);
    const bytes = encodeWav([L, Rr], 48000, 'pcm24', { timeReference: 123456789, description: 'cue 001' });
    const d = decodeWav(bytes);
    expect(d.channels.length).toBe(2); expect(d.channels[0].length).toBe(48001);
    expect(d.sampleRate).toBe(48000); expect(d.bitDepth).toBe(24);
    expect(d.bext?.timeReference).toBe(123456789); expect(d.bext?.description).toBe('cue 001');
    let err = 0; for (let i = 0; i < L.length; i++) err = Math.max(err, Math.abs(d.channels[0][i] - L[i]));
    expect(err).toBeLessThan(2 / 8388608);
  });
  it('float32 is bit exact; 16-bit within 1.5 LSB with dither', () => {
    const L = sig(1000);
    expect(Array.from(decodeWav(encodeWav([L], 44100, 'float32')).channels[0])).toEqual(Array.from(L));
    const d16 = decodeWav(encodeWav([L], 44100, 'pcm16'));
    let err = 0; for (let i = 0; i < L.length; i++) err = Math.max(err, Math.abs(d16.channels[0][i] - L[i]));
    expect(err).toBeLessThan(1.6 / 32768);
  });
  it('repairs a truncated crash-recovery file (bogus data size)', () => {
    const bytes = encodeWav([sig(1000)], 48000, 'pcm16', undefined, false);
    const v = new DataView(bytes.buffer);
    v.setUint32(40, 0xffffffff, true); // data size unknown
    const cut = bytes.slice(0, 44 + 999 * 2 + 1); // odd trailing byte
    const d = decodeWav(cut);
    expect(d.repaired).toBe(true); expect(d.channels[0].length).toBe(999);
  });
  it('rejects non-wav and unsupported codecs', () => {
    expect(() => decodeWav(new Uint8Array(100))).toThrow(WavError);
    const b = encodeWav([sig(10)], 48000, 'pcm16'); new DataView(b.buffer).setUint16(20, 85, true);
    expect(() => decodeWav(b)).toThrow(/codec/);
  });
});

describe('zip', () => {
  it('roundtrip store archive with UTF-8 names and CRC check', async () => {
    const z = createZip([{ name: 'project.json', data: '{"a":1}' }, { name: 'media/дубль 1.wav', data: new Uint8Array([1, 2, 3]) }]);
    const m = await readZip(z);
    expect(new TextDecoder().decode(m.get('project.json'))).toBe('{"a":1}');
    expect(Array.from(m.get('media/дубль 1.wav')!)).toEqual([1, 2, 3]);
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });
  it('rejects traversal, absolute paths, corruption and limits', async () => {
    expect(() => createZip([{ name: '../evil', data: 'x' }])).toThrow(ZipError);
    expect(() => createZip([{ name: 'C:/x', data: 'x' }])).toThrow(ZipError);
    const z = createZip([{ name: 'a.txt', data: 'hello' }]);
    const bad = z.slice(); bad[30 + 5] ^= 0xff; // flip payload byte
    await expect(readZip(bad)).rejects.toThrow(/CRC/);
    await expect(readZip(z, { maxEntries: 5, maxTotalBytes: 3, maxEntryBytes: 100 })).rejects.toThrow(/limit/);
    // craft traversal name inside an archive
    const t = createZip([{ name: 'xx/evil', data: 'x' }]);
    const s = new TextDecoder('latin1').decode(t).replace(/xx\/evil/g, '../evil');
    const t2 = Uint8Array.from(s, ch => ch.charCodeAt(0));
    await expect(readZip(t2)).rejects.toThrow(/traversal/);
    await expect(readZip(new Uint8Array(50))).rejects.toThrow(ZipError);
  });
  it('reads deflate entries via DecompressionStream', async () => {
    const data = new TextEncoder().encode('abc'.repeat(1000));
    const cs = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const comp = new Uint8Array(await new Response(cs).arrayBuffer());
    const z = createZip([{ name: 'f.txt', data: comp }]);
    // patch method=8, sizes
    const v = new DataView(z.buffer);
    v.setUint16(8, 8, true); v.setUint32(14, crc32(data), true); v.setUint32(22, data.length, true);
    const cd = v.getUint32(z.length - 6, true);
    v.setUint16(cd + 10, 8, true); v.setUint32(cd + 16, crc32(data), true); v.setUint32(cd + 24, data.length, true);
    const m = await readZip(z);
    expect(m.get('f.txt')!.length).toBe(3000);
  });
});

describe('rpp', () => {
  it('writes tracks/items with exact positions and source offsets', () => {
    const p = createProject('r');
    const t = E.addTrack(p, 'Aki / VO');
    const m = { id: 'abcdef1234', name: 'take.wav', kind: 'audio' as const, mime: 'audio/wav', size: 1, sampleRate: 48000, channels: 1, frames: 96000, durationSec: 2, source: 'recording' as const, createdAt: '' };
    E.addMedia(p, m);
    E.addClip(p, { trackId: t.id, mediaId: m.id, name: 'T1', start: 72000, srcOffset: 480, length: 48000, gainDb: -6, fadeIn: 240, fadeOut: 480, muted: false });
    E.addCue(p, 72000, 120000, { original: 'Hi' });
    const rpp = toRPP(p);
    expect(rpp.startsWith('<REAPER_PROJECT')).toBe(true);
    expect(rpp).toContain('SAMPLERATE 48000');
    const items = parseRPPItems(rpp);
    expect(items).toEqual([{ track: 'Aki / VO', position: 1.5, length: 1, soffs: 0.01, file: 'media/take_abcdef12.wav' }]);
    expect((rpp.match(/</g) ?? []).length).toBe((rpp.match(/^\s*>$/gm) ?? []).length);
  });
  it('writes volume and pan envelopes (pan sign flipped for REAPER)', () => {
    const p = createProject('r');
    const t = E.addTrack(p, 'FX');
    E.setAutomation(p, t.id, [{ pos: 0, db: 0 }, { pos: 48000, db: -6.0206 }]);
    E.setPanAutomation(p, t.id, [{ pos: 24000, pan: -1 }, { pos: 96000, pan: 0.5 }]);
    const rpp = toRPP(p);
    const vol = rpp.slice(rpp.indexOf('<VOLENV2'), rpp.indexOf('>', rpp.indexOf('<VOLENV2')));
    expect(vol).toContain('PT 0 1.000000 0'); expect(vol).toContain('PT 1 0.500000 0');
    const pan = rpp.slice(rpp.indexOf('<PANENV2'), rpp.indexOf('>', rpp.indexOf('<PANENV2')));
    expect(pan).toContain('PT 0.5 1.000000 0'); expect(pan).toContain('PT 2 -0.500000 0');
    expect((rpp.match(/</g) ?? []).length).toBe((rpp.match(/^\s*>$/gm) ?? []).length);
  });
});

describe('speaker detection on import', () => {
  it('parseSubtitles(…, detectSpeakers) splits "Name: line"', () => {
    const r = parseSubtitles('1\n00:00:01,000 --> 00:00:02,000\nAki: Hello there\n\n2\n00:00:03,000 --> 00:00:04,000\n12:30 is the time\n', 48000, true);
    expect(r.cues[0].speaker).toBe('Aki'); expect(r.cues[0].text).toBe('Hello there');
    expect(r.cues[1].speaker).toBeUndefined();
  });
});

import { inspectMp4 } from '../src/core/mp4inspect';
import { readFileSync } from 'node:fs';
describe('mp4 inspector', () => {
  it('reads tracks/durations of the ffmpeg-generated fixture', () => {
    const info = inspectMp4(new Uint8Array(readFileSync(new URL('../public/fixtures/demo_episode.mp4', import.meta.url))));
    const v = info.tracks.find(t => t.handler === 'vide')!, a = info.tracks.find(t => t.handler === 'soun')!;
    expect(v.codec).toBe('avc1'); expect(v.width).toBe(640); expect(v.height).toBe(360);
    expect(v.durationSec).toBeCloseTo(16, 1);
    expect(a.codec).toBe('mp4a'); expect(a.sampleRate).toBe(48000); expect(a.channels).toBe(2);
    expect(info.fastStart).toBe(true);
    expect(() => inspectMp4(new Uint8Array(64))).toThrow();
  });
});
