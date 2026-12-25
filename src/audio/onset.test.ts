import { describe, expect, it } from 'vitest';
import { OnsetDetector } from './onset';

describe('OnsetDetector', () => {
  it('is quiet for a steady spectrum and spikes when energy rises', () => {
    const d = new OnsetDetector({ maxBin: 32 });
    const steady = new Uint8Array(32).fill(100);
    expect(d.push(steady)).toBe(0);
    expect(d.push(steady)).toBe(0);
    const hit = new Uint8Array(32).fill(200);
    expect(d.push(hit)).toBeGreaterThan(0.3);
  });

  it('ignores falling energy', () => {
    const d = new OnsetDetector({ maxBin: 32 });
    d.push(new Uint8Array(32).fill(200));
    expect(d.push(new Uint8Array(32).fill(50))).toBe(0);
  });

  it('weights bass bins more heavily', () => {
    const bass = new OnsetDetector({ maxBin: 64, bassBins: 8 });
    const treble = new OnsetDetector({ maxBin: 64, bassBins: 8 });
    const base = new Uint8Array(64).fill(50);
    bass.push(base);
    treble.push(base);
    const bassHit = base.slice();
    bassHit.fill(150, 0, 8);
    const trebleHit = base.slice();
    trebleHit.fill(150, 40, 48);
    expect(bass.push(bassHit)).toBeGreaterThan(treble.push(trebleHit));
  });

  it('a kick drum outweighs a quieter hi-hat that covers far more bins', () => {
    // Regression: on a dB scale, broadband hi-hats used to win and the
    // tracker locked onto the off-beats.
    const d = new OnsetDetector({ maxBin: 256, bassBins: 8 });
    const base = new Uint8Array(256).fill(40);
    d.push(base);
    const kick = base.slice();
    kick.fill(220, 0, 8); // big jump, few bins
    const kickStrength = d.push(kick);
    d.push(base);
    const hat = base.slice();
    hat.fill(100, 8, 256); // moderate jump, many bins
    const hatStrength = d.push(hat);
    expect(kickStrength).toBeGreaterThan(hatStrength);
  });
});
