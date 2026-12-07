// ZIP archive writer (store) and validating reader (store + deflate via
// DecompressionStream). Used for project archives and actor packages.
// Security: rejects path traversal, absolute paths, duplicate names, oversized
// archives and entry-size mismatches. ZIP64 is not implemented (limit 4 GB).

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();

export function crc32(data: Uint8Array, crc = 0): number {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipEntryIn { name: string; data: Uint8Array | string; date?: Date }
const enc = new TextEncoder();

export class ZipError extends Error {}

export function safeEntryName(name: string): string {
  const n = name.replace(/\\/g, '/');
  if (!n || n.length > 400) throw new ZipError(`Invalid entry name: ${name}`);
  if (n.startsWith('/') || /^[a-zA-Z]:/.test(n)) throw new ZipError(`Absolute path in archive: ${name}`);
  if (n.split('/').some(seg => seg === '..')) throw new ZipError(`Path traversal in archive: ${name}`);
  if (/[\x00-\x1f]/.test(n)) throw new ZipError(`Control characters in entry name: ${name}`);
  return n;
}

function dosTime(d: Date) {
  return {
    time: ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() / 2) & 31),
    date: (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31),
  };
}

export function createZip(entries: ZipEntryIn[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const names = new Set<string>();
  for (const e of entries) {
    const name = safeEntryName(e.name);
    if (names.has(name)) throw new ZipError(`Duplicate entry ${name}`);
    names.add(name);
    const data = typeof e.data === 'string' ? enc.encode(e.data) : e.data;
    const nameBytes = enc.encode(name);
    const crc = crc32(data);
    const { time, date } = dosTime(e.date ?? new Date());
    if (offset + data.length > 0xfffffff0) throw new ZipError('Archive exceeds 4 GB (ZIP64 not implemented)');
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); // UTF-8 names
    lh.setUint16(8, 0, true); lh.setUint16(10, time, true); lh.setUint16(12, date, true);
    lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true);
    lh.setUint16(26, nameBytes.length, true); lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), nameBytes, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true); ch.setUint16(12, time, true); ch.setUint16(14, date, true);
    ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true);
    ch.setUint16(28, nameBytes.length, true); ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let p = 0; for (const a of all) { out.set(a, p); p += a.length; }
  return out;
}

export interface ZipLimits { maxEntries: number; maxTotalBytes: number; maxEntryBytes: number }
export const DEFAULT_ZIP_LIMITS: ZipLimits = { maxEntries: 5000, maxTotalBytes: 2 * 1024 ** 3, maxEntryBytes: 1024 ** 3 };

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new ZipError('Deflate not supported in this environment');
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function readZip(u8: Uint8Array, limits: ZipLimits = DEFAULT_ZIP_LIMITS): Promise<Map<string, Uint8Array>> {
  const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new ZipError('Not a ZIP archive (no end of central directory)');
  const count = v.getUint16(eocd + 10, true);
  const cdOff = v.getUint32(eocd + 16, true);
  if (count > limits.maxEntries) throw new ZipError(`Too many entries (${count})`);
  if (cdOff >= u8.length) throw new ZipError('Corrupt central directory offset');
  const out = new Map<string, Uint8Array>();
  const dec = new TextDecoder();
  let p = cdOff, total = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > u8.length || v.getUint32(p, true) !== 0x02014b50) throw new ZipError('Corrupt central directory');
    const method = v.getUint16(p + 10, true), crc = v.getUint32(p + 16, true);
    const csize = v.getUint32(p + 20, true), usize = v.getUint32(p + 24, true);
    const nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true);
    const lho = v.getUint32(p + 42, true);
    const name = safeEntryName(dec.decode(u8.subarray(p + 46, p + 46 + nlen)));
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    if (out.has(name)) throw new ZipError(`Duplicate entry ${name}`);
    if (usize > limits.maxEntryBytes) throw new ZipError(`Entry too large: ${name}`);
    total += usize;
    if (total > limits.maxTotalBytes) throw new ZipError('Archive expands beyond size limit');
    if (lho + 30 > u8.length || v.getUint32(lho, true) !== 0x04034b50) throw new ZipError(`Corrupt local header: ${name}`);
    const start = lho + 30 + v.getUint16(lho + 26, true) + v.getUint16(lho + 28, true);
    if (start + csize > u8.length) throw new ZipError(`Truncated entry: ${name}`);
    const raw = u8.subarray(start, start + csize);
    let data: Uint8Array;
    if (method === 0) data = raw.slice();
    else if (method === 8) data = await inflateRaw(raw);
    else throw new ZipError(`Unsupported compression method ${method} (${name})`);
    if (data.length !== usize) throw new ZipError(`Size mismatch: ${name}`);
    if (crc32(data) !== crc) throw new ZipError(`CRC mismatch: ${name}`);
    out.set(name, data);
  }
  return out;
}
