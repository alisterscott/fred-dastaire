import { describe, expect, it } from 'vitest';
import { BandOnsetDetector, BeatSignals, OnsetDetector } from './onset';
import { rng } from '../test/synth';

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

describe('BandOnsetDetector', () => {
  it('is quiet for a steady spectrum, spikes when a band gets louder, and ignores it getting quieter', () => {
    const d = new BandOnsetDetector();
    const steady = new Uint8Array(256).fill(100);
    expect(d.push(steady)).toBe(0);
    expect(d.push(steady)).toBe(0);
    const louder = steady.slice().fill(200, 32, 64); // one band, ~10 dB up... and then some
    expect(d.push(louder)).toBeGreaterThan(0.02);
    expect(d.push(steady)).toBe(0);
  });

  it('hears a beat through room noise that buries it bin by bin', () => {
    // A phone across the room: every bin jitters by several dB from one spectrum to the next (noise), and the
    // beat is a modest rise across the mids. Compare each detector's response on the beat with its response between.
    const random = rng(5);
    const spectrum = (beat: boolean) => Uint8Array.from({ length: 256 }, (_, i) => 90 + 25 * random() + (beat && i >= 16 && i < 128 ? 12 : 0));
    const contrast = (push: (s: Uint8Array) => number) => {
      let onBeat = 0;
      let between = 0;
      for (let frame = 0; frame < 400; frame++) {
        const beat = frame % 20 === 0;
        const v = push(spectrum(beat));
        if (beat) onBeat += v / 20;
        else between += v / 380;
      }
      return onBeat / between;
    };
    const bins = new OnsetDetector();
    const bands = new BandOnsetDetector();
    const binContrast = contrast((s) => bins.push(s));
    const bandContrast = contrast((s) => bands.push(s));
    expect(bandContrast).toBeGreaterThan(3);
    expect(bandContrast).toBeGreaterThan(2 * binContrast);
  });
});

describe('BeatSignals', () => {
  it('gives the band onset for the tempo and the bass-weighted onset for the beats', () => {
    const signals = new BeatSignals();
    const base = new Uint8Array(256).fill(50);
    signals.push(base);
    const kick = base.slice().fill(150, 0, 8);
    const { onset, accent } = signals.push(kick);
    const bands = new BandOnsetDetector();
    const bins = new OnsetDetector();
    bands.push(base);
    bins.push(base);
    expect(onset).toBe(bands.push(kick));
    expect(accent).toBe(bins.push(kick));
  });
});
