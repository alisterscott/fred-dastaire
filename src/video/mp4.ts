/**
 * A small MP4 reader: finds the H.264 video track and lists its samples
 * (compressed frames) with their place in the file, display time and whether
 * each is a keyframe. That is everything WebCodecs needs to decode the clip
 * without a <video> element.
 *
 * It handles what our clips and ordinary phone or camera MP4s use (one video
 * track, B-frames, edit lists, 32- or 64-bit offsets), not every corner of the
 * format: anything it doesn't understand throws NotSupported, and the caller
 * falls back to decoding with a <video> element.
 */

export class NotSupported extends Error {}

export interface Mp4Sample {
  /** Byte offset and length of the compressed frame in the file. */
  offset: number;
  size: number;
  /** When it is shown, in seconds from the start of the clip. */
  time: number;
  /** How long it is shown, in seconds. */
  duration: number;
  key: boolean;
}

export interface Mp4Track {
  /** WebCodecs codec string, e.g. "avc1.64001e". */
  codec: string;
  /** The avcC record: the decoder's configuration. */
  description: Uint8Array;
  width: number;
  height: number;
  /** Length of the clip in seconds. */
  duration: number;
  /** In decode order (the order to feed the decoder). */
  samples: Mp4Sample[];
}

interface Box {
  type: string;
  /** Where the box's contents start and end. */
  start: number;
  end: number;
}

function* boxes(view: DataView, start: number, end: number): Generator<Box> {
  let at = start;
  while (at + 8 <= end) {
    let size = view.getUint32(at);
    const type = String.fromCharCode(view.getUint8(at + 4), view.getUint8(at + 5), view.getUint8(at + 6), view.getUint8(at + 7));
    let header = 8;
    if (size === 1) {
      size = Number(view.getBigUint64(at + 8));
      header = 16;
    } else if (size === 0) {
      size = end - at; // runs to the end
    }
    if (size < header || at + size > end) throw new NotSupported(`Damaged MP4 box "${type}"`);
    yield { type, start: at + header, end: at + size };
    at += size;
  }
}

function child(view: DataView, parent: Box, type: string): Box | undefined {
  for (const b of boxes(view, parent.start, parent.end)) if (b.type === type) return b;
  return undefined;
}

function need(box: Box | undefined, what: string): Box {
  if (!box) throw new NotSupported(`MP4 has no ${what}`);
  return box;
}

export function parseMp4(buffer: ArrayBuffer): Mp4Track {
  const view = new DataView(buffer);
  const top = { type: 'file', start: 0, end: buffer.byteLength };
  const first = boxes(view, 0, buffer.byteLength).next();
  if (first.done || first.value.type !== 'ftyp') throw new NotSupported('Not an MP4 file');
  const moov = need(child(view, top, 'moov'), 'movie header');

  // The first video track.
  let trak: Box | undefined;
  for (const b of boxes(view, moov.start, moov.end)) {
    if (b.type !== 'trak') continue;
    const hdlr = child(view, need(child(view, b, 'mdia'), 'media box'), 'hdlr');
    if (hdlr && view.getUint32(hdlr.start + 8) === 0x76696465 /* 'vide' */) {
      trak = b;
      break;
    }
  }
  trak = need(trak, 'video track');
  const mdia = need(child(view, trak, 'mdia'), 'media box');
  const stbl = need(child(view, need(child(view, mdia, 'minf'), 'media info'), 'stbl'), 'sample table');

  // Timescale: ticks per second.
  const mdhd = need(child(view, mdia, 'mdhd'), 'media header');
  const timescale = view.getUint8(mdhd.start) === 1 ? view.getUint32(mdhd.start + 20) : view.getUint32(mdhd.start + 12);

  // Sample description: must be H.264 with an avcC record.
  const stsd = need(child(view, stbl, 'stsd'), 'sample description');
  const entry = boxes(view, stsd.start + 8, stsd.end).next().value;
  if (!entry || (entry.type !== 'avc1' && entry.type !== 'avc3')) throw new NotSupported(`Video codec "${entry?.type}" isn't H.264`);
  const width = view.getUint16(entry.start + 24);
  const height = view.getUint16(entry.start + 26);
  const avcC = need(child(view, { type: entry.type, start: entry.start + 78, end: entry.end }, 'avcC'), 'H.264 configuration');
  const description = new Uint8Array(buffer.slice(avcC.start, avcC.end));
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  const codec = `avc1.${hex(description[1])}${hex(description[2])}${hex(description[3])}`;

  // Sample sizes.
  const stsz = need(child(view, stbl, 'stsz'), 'sample sizes');
  const fixedSize = view.getUint32(stsz.start + 4);
  const count = view.getUint32(stsz.start + 8);
  const sizes = Array.from({ length: count }, (_, i) => fixedSize || view.getUint32(stsz.start + 12 + i * 4));

  // Decode times, from runs of equal durations.
  const stts = need(child(view, stbl, 'stts'), 'sample times');
  const durations: number[] = [];
  for (let i = 0, n = view.getUint32(stts.start + 4); i < n; i++) {
    const run = view.getUint32(stts.start + 8 + i * 8);
    const delta = view.getUint32(stts.start + 12 + i * 8);
    for (let j = 0; j < run; j++) durations.push(delta);
  }

  // Display-time offsets (B-frames are decoded before the frames they sit between).
  const offsets = new Array<number>(count).fill(0);
  const ctts = child(view, stbl, 'ctts');
  if (ctts) {
    const signed = view.getUint8(ctts.start) === 1;
    let s = 0;
    for (let i = 0, n = view.getUint32(ctts.start + 4); i < n; i++) {
      const run = view.getUint32(ctts.start + 8 + i * 8);
      const offset = signed ? view.getInt32(ctts.start + 12 + i * 8) : view.getUint32(ctts.start + 12 + i * 8);
      for (let j = 0; j < run && s < count; j++) offsets[s++] = offset;
    }
  }

  // Keyframes (no table means every frame is one).
  const stss = child(view, stbl, 'stss');
  const keys = new Set<number>();
  if (stss) for (let i = 0, n = view.getUint32(stss.start + 4); i < n; i++) keys.add(view.getUint32(stss.start + 8 + i * 4) - 1);

  // Where each sample is: chunks of consecutive samples at listed offsets.
  const stco = child(view, stbl, 'stco');
  const co64 = child(view, stbl, 'co64');
  const chunkTable = need(stco ?? co64, 'chunk offsets');
  const chunkCount = view.getUint32(chunkTable.start + 4);
  const chunkOffset = (c: number) =>
    stco ? view.getUint32(chunkTable.start + 8 + c * 4) : Number(view.getBigUint64(chunkTable.start + 8 + c * 8));
  const stsc = need(child(view, stbl, 'stsc'), 'sample chunks');
  const runs = Array.from({ length: view.getUint32(stsc.start + 4) }, (_, i) => ({
    firstChunk: view.getUint32(stsc.start + 8 + i * 12) - 1,
    perChunk: view.getUint32(stsc.start + 12 + i * 12),
  }));

  const samples: Mp4Sample[] = [];
  let s = 0;
  let decodeTime = 0;
  for (let c = 0, r = 0; c < chunkCount && s < count; c++) {
    while (r + 1 < runs.length && runs[r + 1].firstChunk <= c) r++;
    let at = chunkOffset(c);
    for (let j = 0; j < runs[r].perChunk && s < count; j++, s++) {
      if (at + sizes[s] > buffer.byteLength) throw new NotSupported('MP4 is cut short');
      const duration = durations[s] ?? durations[durations.length - 1] ?? 0;
      samples.push({ offset: at, size: sizes[s], time: decodeTime + offsets[s], duration, key: !stss || keys.has(s) });
      at += sizes[s];
      decodeTime += duration;
    }
  }
  if (samples.length === 0) throw new NotSupported('MP4 has no video frames');

  // Start the clip at its first shown frame (this is what an edit list usually does), in seconds.
  const start = Math.min(...samples.map((x) => x.time));
  let end = 0;
  for (const x of samples) {
    x.time = (x.time - start) / timescale;
    x.duration /= timescale;
    end = Math.max(end, x.time + x.duration);
  }
  return { codec, description, width, height, duration: end, samples };
}
