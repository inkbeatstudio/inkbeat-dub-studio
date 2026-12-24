// MP4/MOV demuxing without loading the file into memory (mp4box.js, BSD-3-Clause).
// Only the index boxes are parsed (moov); media bytes are read on demand by byte range,
// so a 2-hour, several-GB film costs a few MB of RAM to open. Works in workers.
import { createFile, DataStream, MP4BoxBuffer } from 'mp4box';

export interface DemuxSample { time: number; dts: number; dur: number; offset: number; size: number; key: boolean }
export interface DemuxTrack { id: number; codec: string; timescale: number; duration: number; samples: DemuxSample[]; description?: Uint8Array; width?: number; height?: number; sampleRate?: number; channels?: number }
export interface Demuxed { duration: number; video?: DemuxTrack; audio?: DemuxTrack }

const READ = 4 << 20;

/** True when the blob looks like ISO-BMFF (MP4, MOV, M4A, 3GP). */
export async function isMp4(blob: Blob): Promise<boolean> {
  const h = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const t = String.fromCharCode(h[4], h[5], h[6], h[7]);
  return ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(t);
}

/** Codec-private bytes for WebCodecs (avcC/hvcC/vpcC/av1C contents, or AAC AudioSpecificConfig). */
function description(entry: Record<string, unknown>): Uint8Array | undefined {
  for (const k of ['avcC', 'hvcC', 'vpcC', 'av1C']) {
    const box = entry[k] as { write(s: unknown): void } | undefined;
    if (box) {
      const s = new DataStream(undefined, 0);   // big-endian by default
      box.write(s);
      return new Uint8Array(s.buffer as ArrayBuffer, 8);   // strip the box header
    }
  }
  const esds = entry.esds as { esd?: { findDescriptor(tag: number): { findDescriptor(tag: number): { data: Uint8Array } | undefined } | undefined } } | undefined;
  const dsi = esds?.esd?.findDescriptor(4)?.findDescriptor(5);
  return dsi?.data ? new Uint8Array(dsi.data) : undefined;
}

export async function demux(blob: Blob): Promise<Demuxed> {
  const mp4 = createFile(false);
  let ready: unknown = null, err: string | null = null;
  mp4.onReady = info => { ready = info; };
  mp4.onError = (_m: string, e: string) => { err = e; };
  let offset = 0, guard = 0;
  while (!ready && !err && offset < blob.size && guard++ < 4096) {
    const ab = await blob.slice(offset, Math.min(blob.size, offset + READ)).arrayBuffer();
    const next = mp4.appendBuffer(MP4BoxBuffer.fromArrayBuffer(ab, offset), offset + ab.byteLength >= blob.size);
    offset = next > offset ? next : offset + ab.byteLength;
  }
  if (err) throw new Error(`MP4 parse error: ${err}`);
  if (!ready) throw new Error('MP4 index (moov) not found');
  const info = ready as { duration: number; timescale: number; videoTracks: { id: number; codec: string; timescale: number; duration: number; video?: { width: number; height: number } }[]; audioTracks: { id: number; codec: string; timescale: number; duration: number; audio?: { sample_rate: number; channel_count: number } }[] };
  const track = (t: { id: number; codec: string; timescale: number; duration: number }): DemuxTrack => {
    const trak = mp4.getTrackById(t.id) as unknown as { mdia: { minf: { stbl: { stsd: { entries: Record<string, unknown>[] } } } } };
    const samples = mp4.getTrackSamplesInfo(t.id).map(s => ({ time: s.cts / s.timescale, dts: s.dts / s.timescale, dur: s.duration / s.timescale, offset: s.offset, size: s.size, key: s.is_sync }));
    return { id: t.id, codec: t.codec, timescale: t.timescale, duration: t.duration / t.timescale, samples, description: description(trak.mdia.minf.stbl.stsd.entries[0]) };
  };
  const v = info.videoTracks[0], a = info.audioTracks[0];
  const out: Demuxed = { duration: info.duration / info.timescale };
  if (v) out.video = { ...track(v), width: v.video?.width, height: v.video?.height };
  if (a) out.audio = { ...track(a), sampleRate: a.audio?.sample_rate, channels: a.audio?.channel_count };
  return out;
}

/** Read the bytes of many samples with few large reads (samples that sit close together share one read). */
export async function* readSamples(blob: Blob, samples: DemuxSample[], window = 8 << 20, maxGap = 256 << 10): AsyncGenerator<{ s: DemuxSample; data: Uint8Array }> {
  let i = 0;
  while (i < samples.length) {
    const start = samples[i].offset;
    let j = i, end = start;
    while (j < samples.length && samples[j].offset >= start && samples[j].offset + samples[j].size - start <= window && (j === i || samples[j].offset - end <= maxGap)) { end = Math.max(end, samples[j].offset + samples[j].size); j++; }
    if (j === i) { j = i + 1; end = start + samples[i].size; }
    const buf = new Uint8Array(await blob.slice(start, end).arrayBuffer());
    for (let k = i; k < j; k++) yield { s: samples[k], data: buf.subarray(samples[k].offset - start, samples[k].offset - start + samples[k].size) };
    i = j;
  }
}
