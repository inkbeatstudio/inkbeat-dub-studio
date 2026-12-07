// Minimal ISO-BMFF (MP4/MOV) inspector used to verify exported videos:
// lists tracks with handler type, codec fourcc, timescale and duration.
export interface Mp4Track { handler: string; codec: string; timescale: number; durationSec: number; width?: number; height?: number; sampleRate?: number; channels?: number }
export interface Mp4Info { brand: string; durationSec: number; tracks: Mp4Track[]; fastStart: boolean }

export class Mp4Error extends Error {}

function boxes(v: DataView, start: number, end: number): { type: string; start: number; size: number; body: number }[] {
  const out = [];
  let o = start;
  while (o + 8 <= end) {
    let size = v.getUint32(o);
    const type = String.fromCharCode(v.getUint8(o + 4), v.getUint8(o + 5), v.getUint8(o + 6), v.getUint8(o + 7));
    let body = o + 8;
    if (size === 1) { size = Number(v.getBigUint64(o + 8)); body = o + 16; }
    else if (size === 0) size = end - o;
    if (size < 8 || o + size > end) break;
    out.push({ type, start: o, size, body });
    o += size;
  }
  return out;
}
const child = (v: DataView, b: { body: number; start: number; size: number }, type: string, skip = 0) => boxes(v, b.body + skip, b.start + b.size).find(x => x.type === type);

export function inspectMp4(u8: Uint8Array): Mp4Info {
  const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const top = boxes(v, 0, u8.length);
  const ftyp = top.find(b => b.type === 'ftyp');
  const moov = top.find(b => b.type === 'moov');
  if (!ftyp || !moov) throw new Mp4Error('Not an MP4/MOV file (ftyp/moov missing)');
  const mdat = top.find(b => b.type === 'mdat');
  const brand = String.fromCharCode(...u8.subarray(ftyp.body, ftyp.body + 4));
  const mvhd = child(v, moov, 'mvhd');
  let durationSec = 0;
  if (mvhd) {
    const ver = v.getUint8(mvhd.body);
    const ts = v.getUint32(mvhd.body + (ver ? 20 : 12));
    const dur = ver ? Number(v.getBigUint64(mvhd.body + 24)) : v.getUint32(mvhd.body + 16);
    durationSec = ts ? dur / ts : 0;
  }
  const tracks: Mp4Track[] = [];
  for (const trak of boxes(v, moov.body, moov.start + moov.size).filter(b => b.type === 'trak')) {
    const mdia = child(v, trak, 'mdia'); if (!mdia) continue;
    const mdhd = child(v, mdia, 'mdhd'), hdlr = child(v, mdia, 'hdlr');
    const minf = child(v, mdia, 'minf'); const stbl = minf && child(v, minf, 'stbl'); const stsd = stbl && child(v, stbl, 'stsd');
    const t: Mp4Track = { handler: '', codec: '', timescale: 0, durationSec: 0 };
    if (hdlr) t.handler = String.fromCharCode(...u8.subarray(hdlr.body + 8, hdlr.body + 12));
    if (mdhd) {
      const ver = v.getUint8(mdhd.body);
      t.timescale = v.getUint32(mdhd.body + (ver ? 20 : 12));
      const dur = ver ? Number(v.getBigUint64(mdhd.body + 24)) : v.getUint32(mdhd.body + 16);
      t.durationSec = t.timescale ? dur / t.timescale : 0;
    }
    if (stsd) {
      const entry = stsd.body + 8; // version/flags(4) + count(4)
      t.codec = String.fromCharCode(...u8.subarray(entry + 4, entry + 8));
      if (t.handler === 'vide') { t.width = v.getUint16(entry + 32); t.height = v.getUint16(entry + 34); }
      if (t.handler === 'soun') { t.channels = v.getUint16(entry + 24); t.sampleRate = v.getUint32(entry + 32) >>> 16; }
    }
    tracks.push(t);
  }
  return { brand, durationSec, tracks, fastStart: !!mdat && moov.start < mdat.start };
}
