import { describe, expect, it } from 'vitest';
import { heldLevel } from './engine';

describe('heldLevel', () => {
  it('jumps up to a loud frame immediately', () => {
    expect(heldLevel(0, [100, 100], 2, 0.016, 0.4)).toBe(100);
  });

  it('holds through short gaps between beats', () => {
    let level = heldLevel(0, [100, 100], 2, 0, 0.4);
    // Half a second of silence (between beats at 120 BPM and slower).
    for (let i = 0; i < 30; i++) level = heldLevel(level, [0, 0], 2, 1 / 60, 0.4);
    expect(level).toBeGreaterThan(60);
  });

  it('falls away during real silence', () => {
    let level = 100;
    for (let i = 0; i < 600; i++) level = heldLevel(level, [0, 0], 2, 1 / 60, 0.4);
    expect(level).toBeLessThan(1);
  });
});
