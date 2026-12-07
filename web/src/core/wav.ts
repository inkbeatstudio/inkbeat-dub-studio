// RIFF/WAVE codec: PCM 8/16/24/32 and IEEE float 32/64 (incl. EXTENSIBLE).
// Encoder writes optional BWF `bext` (TimeReference = timeline position).
// Decoder tolerates truncated files / bogus data sizes (crash-recovered takes).

export interface WavData { sampleRate: number; channels: Float32Array[]; bitDepth: number; float: boolean; repaired: boolean; bext?: BextInfo }
export interface BextInfo { description: string; originator: string; originatorRef: string; date: string; time: string; timeReference: number }
export type WavFormat = 'pcm16' | 'pcm24' | 'float32';

export class WavError extends Error {}

function writeStr(v: DataView, off: number, s: string, len?: number) {
  const n = len ?? s.length;
  for (let i = 0; i < n; i++) v.setUint8(off + i, i < s.length ? s.charCodeAt(i) & 0x7f : 0);
}

export function encodeWav(channels: Float32Array[], sampleRate: number, format: WavFormat = 'pcm24', bext?: Partial<BextInfo>, dither = format === 'pcm16'): Uint8Array {
  const nch = channels.length;
  if (nch < 1) throw new WavError('No channels');
  const frames = channels[0].length;
  if (channels.some(c => c.length !== frames)) throw new WavError('Channel length mismatch');
  const bytes = format === 'pcm16' ? 2 : format === 'pcm24' ? 3 : 4;
  const isFloat = format === 'float32';
  const dataLen = frames * nch * bytes;
  const bextLen = bext ? 602 : 0;
  const total = 12 + 24 + (bext ? 8 + bextLen : 0) + 8 + dataLen + (dataLen & 1);
  if (total > 0xffffffff) throw new WavError('File exceeds 4 GB RIFF limit (RF64 not implemented)');
  const buf = new ArrayBuffer(total);
  const v = new DataView(buf);
  writeStr(v, 0, 'RIFF'); v.setUint32(4, total - 8, true); writeStr(v, 8, 'WAVE');
  let o = 12;
  writeStr(v, o, 'fmt '); v.setUint32(o + 4, 16, true);
  v.setUint16(o + 8, isFloat ? 3 : 1, true); v.setUint16(o + 10, nch, true);
  v.setUint32(o + 12, sampleRate, true); v.setUint32(o + 16, sampleRate * nch * bytes, true);
  v.setUint16(o + 20, nch * bytes, true); v.setUint16(o + 22, bytes * 8, true);
  o += 24;
  if (bext) {
    writeStr(v, o, 'bext'); v.setUint32(o + 4, bextLen, true);
    const b = o + 8;
    writeStr(v, b, bext.description ?? '', 256);
    writeStr(v, b + 256, bext.originator ?? 'INKBEAT DUB STUDIO', 32);
    writeStr(v, b + 288, bext.originatorRef ?? '', 32);
    const now = new Date();
    writeStr(v, b + 320, bext.date ?? now.toISOString().slice(0, 10), 10);
    writeStr(v, b + 330, bext.time ?? now.toISOString().slice(11, 19).replace(/:/g, ':'), 8);
    const tr = Math.max(0, Math.floor(bext.timeReference ?? 0));
    v.setUint32(b + 338, tr % 0x100000000, true); v.setUint32(b + 342, Math.floor(tr / 0x100000000), true);
    v.setUint16(b + 346, 1, true); // version
    o += 8 + bextLen;
  }
  writeStr(v, o, 'data'); v.setUint32(o + 4, dataLen, true); o += 8;
  let seed = 22222;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < nch; c++) {
      let x = channels[c][i];
      if (!Number.isFinite(x)) x = 0;
      if (isFloat) { v.setFloat32(o, x, true); o += 4; continue; }
      x = Math.max(-1, Math.min(1, x));
      if (bytes === 2) {
        let s = x * 32768 + (dither ? (rnd() - rnd()) : 0);  // TPDF +-1 LSB
        s = Math.max(-32768, Math.min(32767, Math.round(s)));
        v.setInt16(o, s, true); o += 2;
      } else {
        const s = Math.max(-8388608, Math.min(8388607, Math.round(x * 8388608)));
        v.setUint8(o, s & 0xff); v.setUint8(o + 1, (s >> 8) & 0xff); v.setUint8(o + 2, (s >> 16) & 0xff); o += 3;
      }
    }
  }
  return new Uint8Array(buf);
}

export function decodeWav(input: ArrayBuffer | Uint8Array): WavData {
  const u8 = input instanceof Uint8Array ? input : new Uint8Array(input);
  const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const str = (o: number) => String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);
  if (u8.length < 12 || str(0) !== 'RIFF' || str(8) !== 'WAVE') throw new WavError('Not a RIFF/WAVE file');
  let o = 12, fmt: { tag: number; ch: number; rate: number; bits: number; align: number } | null = null;
  let dataOff = -1, dataLen = 0, repaired = false, bext: BextInfo | undefined;
  while (o + 8 <= u8.length) {
    const id = str(o); let len = v.getUint32(o + 4, true);
    const body = o + 8;
    if (id === 'fmt ') {
      let tag = v.getUint16(body, true);
      const ch = v.getUint16(body + 2, true), rate = v.getUint32(body + 4, true), align = v.getUint16(body + 12, true), bits = v.getUint16(body + 14, true);
      if (tag === 0xfffe && len >= 40) tag = v.getUint16(body + 24, true); // EXTENSIBLE subformat
      fmt = { tag, ch, rate, bits, align };
    } else if (id === 'bext' && len >= 346) {
      const rd = (a: number, n: number) => { let s = ''; for (let i = 0; i < n && u8[a + i]; i++) s += String.fromCharCode(u8[a + i]); return s; };
      bext = { description: rd(body, 256), originator: rd(body + 256, 32), originatorRef: rd(body + 288, 32), date: rd(body + 320, 10), time: rd(body + 330, 8), timeReference: v.getUint32(body + 338, true) + v.getUint32(body + 342, true) * 0x100000000 };
    } else if (id === 'data') {
      dataOff = body;
      const avail = u8.length - body;
      if (len === 0 || len === 0xffffffff || len > avail) { len = avail; repaired = true; }
      dataLen = len;
      break;
    }
    if (len > u8.length) break;
    o = body + len + (len & 1);
  }
  if (!fmt) throw new WavError('Missing fmt chunk');
  if (dataOff < 0) throw new WavError('Missing data chunk');
  const { tag, ch, rate, bits } = fmt;
  if (ch < 1 || ch > 32 || rate < 1000 || rate > 768000) throw new WavError('Unsupported channel count or sample rate');
  const isFloat = tag === 3;
  if (!(tag === 1 || tag === 3)) throw new WavError(`Unsupported WAV codec tag ${tag}`);
  const bps = bits / 8;
  if (![1, 2, 3, 4, 8].includes(bps) || (isFloat && bps < 4) || (!isFloat && bps === 8)) throw new WavError(`Unsupported bit depth ${bits}`);
  const frameBytes = bps * ch;
  const frames = Math.floor(dataLen / frameBytes);
  if (dataLen % frameBytes) repaired = true;
  const out = Array.from({ length: ch }, () => new Float32Array(frames));
  let p = dataOff;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < ch; c++) {
      let x: number;
      if (isFloat) x = bps === 4 ? v.getFloat32(p, true) : v.getFloat64(p, true);
      else if (bps === 1) x = (u8[p] - 128) / 128;
      else if (bps === 2) x = v.getInt16(p, true) / 32768;
      else if (bps === 3) { let s = u8[p] | (u8[p + 1] << 8) | (u8[p + 2] << 16); if (s & 0x800000) s |= ~0xffffff; x = s / 8388608; }
      else x = v.getInt32(p, true) / 2147483648;
      out[c][i] = Number.isFinite(x) ? x : 0;
      p += bps;
    }
  }
  return { sampleRate: rate, channels: out, bitDepth: bits, float: isFloat, repaired, bext };
}

/** Quick header inspection used for export verification. */
export function inspectWav(u8: Uint8Array): { sampleRate: number; channels: number; bitDepth: number; frames: number; float: boolean } {
  const d = decodeWav(u8);
  return { sampleRate: d.sampleRate, channels: d.channels.length, bitDepth: d.bitDepth, frames: d.channels[0]?.length ?? 0, float: d.float };
}
