/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NotSupported, parseMp4 } from './mp4';

/** A file from public/clips as an ArrayBuffer. */
function clipFile(name: string): ArrayBuffer {
  const bytes = readFileSync(new URL(`../../public/clips/${name}`, import.meta.url));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

describe('parseMp4', () => {
  it('reads the H.264 track of a dance clip', () => {
    const track = parseMp4(clipFile('astaire-goddard-duet.mp4'));
    expect(track.codec).toBe('avc1.64001e'); // High profile, level 3.0
    expect(track.description[0]).toBe(1); // avcC version
    expect([track.width, track.height]).toEqual([640, 476]);
    expect(track.samples.length).toBe(240);
    expect(track.duration).toBeCloseTo(10, 5);
  });

  it('lists frames in decode order, with display times that start at 0 and step by a frame', () => {
    const track = parseMp4(clipFile('astaire-goddard-duet.mp4'));
    const shown = track.samples.map((s) => s.time).sort((a, b) => a - b);
    expect(shown[0]).toBe(0);
    shown.forEach((t, i) => expect(t).toBeCloseTo(i / 24, 6));
    // B-frames: decode order differs from display order.
    expect(track.samples.map((s) => s.time)).not.toEqual(shown);
    expect(track.samples[0].key).toBe(true);
  });

  it('marks a keyframe every 12 frames (how the clips are encoded, for fast decoding)', () => {
    const track = parseMp4(clipFile('astaire-goddard-duet.mp4'));
    const keys = track.samples.flatMap((s, i) => (s.key ? [i] : []));
    expect(keys.slice(0, 4)).toEqual([0, 12, 24, 36]);
  });

  it('points at every byte of the frame data, without overlaps', () => {
    const buffer = clipFile('astaire-goddard-duet.mp4');
    const track = parseMp4(buffer);
    const sorted = [...track.samples].sort((a, b) => a.offset - b.offset);
    for (let i = 1; i < sorted.length; i++) expect(sorted[i].offset).toBe(sorted[i - 1].offset + sorted[i - 1].size);
    const last = sorted[sorted.length - 1];
    expect(last.offset + last.size).toBeLessThanOrEqual(buffer.byteLength);
    // Each H.264 sample starts with a 4-byte length of its first unit, which fits in the sample.
    for (const s of track.samples) expect(new DataView(buffer).getUint32(s.offset)).toBeLessThanOrEqual(s.size - 4);
  });

  it('reads every clip in the library', () => {
    const list: { id: string; src: string[] }[] = JSON.parse(readFileSync(new URL('../../public/clips/clips.json', import.meta.url), 'utf8'));
    for (const clip of list) {
      const track = parseMp4(clipFile(clip.src[0].replace('clips/', '')));
      expect(track.samples.length, clip.id).toBeGreaterThan(150);
      expect(track.codec, clip.id).toMatch(/^avc1\.[0-9a-f]{6}$/);
    }
  });

  it("refuses what it can't read, so the caller can fall back to a <video> element", () => {
    expect(() => parseMp4(clipFile('metronome.webm'))).toThrow(NotSupported);
    expect(() => parseMp4(new ArrayBuffer(4))).toThrow(NotSupported);
    const cut = clipFile('astaire-goddard-duet.mp4').slice(0, 100_000);
    expect(() => parseMp4(cut)).toThrow(NotSupported);
  });
});
