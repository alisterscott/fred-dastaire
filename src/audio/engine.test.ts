import { describe, expect, it } from 'vitest';
import { bandLevel } from './analysis';
import { heldLevel, silenceSince } from './engine';

describe('bandLevel', () => {
  it('averages the first bins of the spectrum', () => {
    expect(bandLevel([100, 50, 255], 2)).toBe(75);
    expect(bandLevel([100, 50], 8)).toBe(75);
    expect(bandLevel([], 8)).toBe(0);
  });
});

describe('heldLevel', () => {
  it('jumps up to a loud frame immediately', () => {
    expect(heldLevel(0, 100, 0.016, 0.4)).toBe(100);
  });

  it('holds through short gaps between beats', () => {
    let level = heldLevel(0, 100, 0, 0.4);
    // Half a second of silence (between beats at 120 BPM and slower).
    for (let i = 0; i < 30; i++) level = heldLevel(level, 0, 1 / 60, 0.4);
    expect(level).toBeGreaterThan(60);
  });

  it('falls away during real silence', () => {
    let level = 100;
    for (let i = 0; i < 600; i++) level = heldLevel(level, 0, 1 / 60, 0.4);
    expect(level).toBeLessThan(1);
  });
});

describe('silenceSince', () => {
  it('notes when a silence began and keeps that time until the sound comes back', () => {
    let since = silenceSince(null, 50, 1);
    expect(since).toBeNull();
    since = silenceSince(since, 0, 2);
    expect(since).toBe(2);
    since = silenceSince(since, 0, 3.5);
    expect(since).toBe(2);
    expect(silenceSince(since, 50, 4)).toBeNull();
  });
});
