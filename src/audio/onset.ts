/**
 * Onset detectors: how sharply the sound rises in each spectrum, for the beat tracker.
 *
 * BeatSignals gives the tracker two of them. The tempo is found from the rise in
 * whole bands (BandOnsetDetector), which a phone's microphone still hears
 * clearly across a room; where the beats fall is found from the rise in single
 * bins with the bass weighted (OnsetDetector), which keeps them on the kick
 * drum rather than the hi-hats between.
 */

/** Both signals for the beat tracker from one spectrum. */
export class BeatSignals {
  private readonly bands = new BandOnsetDetector();
  private readonly bins = new OnsetDetector();

  /** `onset` for finding the tempo; `accent` for where the beats fall. */
  push(spectrum: ArrayLike<number>): { onset: number; accent: number } {
    return { onset: this.bands.push(spectrum), accent: this.bins.push(spectrum) };
  }

  reset(): void {
    this.bands.reset();
    this.bins.reset();
  }
}

/** Byte value (dB from -100 to -30, as 0..255) to power, relative to -100 dB. */
const POWER = Float64Array.from({ length: 256 }, (_, b) => 10 ** ((b * 70) / 255 / 10));

/**
 * Band-energy onset detector, for finding the tempo.
 *
 * Adds up the power in each octave band (bass to ~6 kHz), and returns how much
 * the bands' levels rose since the last spectrum (in dB, averaged over the bands,
 * roughly 0..1). Through a microphone, room noise makes every quiet bin jitter by
 * several dB from one spectrum to the next, which a bin-by-bin detector can't tell
 * from a drum hit; summed over a band, the jitter averages out and the beat stands
 * out. (Measured with npm run tempo-score, on 28 tracks played through a simulated phone
 * across a room: on the right tempo, or double or half it, 88% of the time instead of 39%.)
 */
export class BandOnsetDetector {
  private prev: Float64Array | null = null;

  /** Where the bands start and end, in bins (each ~23 Hz with a 2048-point FFT at 48 kHz). */
  constructor(private readonly edges: readonly number[] = [0, 4, 8, 16, 32, 64, 128, 256]) {}

  push(spectrum: ArrayLike<number>): number {
    const levels = new Float64Array(this.edges.length - 1);
    for (let b = 0; b < levels.length; b++) {
      const from = this.edges[b];
      const to = Math.min(this.edges[b + 1], spectrum.length);
      let sum = 0;
      for (let i = from; i < to; i++) sum += POWER[spectrum[i] | 0];
      levels[b] = to > from ? 10 * Math.log10(sum / (to - from)) : 0;
    }
    const prev = this.prev;
    this.prev = levels;
    if (!prev) return 0;
    let rise = 0;
    for (let b = 0; b < levels.length; b++) rise += Math.max(0, levels[b] - prev[b]);
    return rise / levels.length / 70;
  }

  reset(): void {
    this.prev = null;
  }
}

/**
 * Spectral-flux onset detector, for where the beats fall.
 *
 * Takes successive magnitude spectra (as produced by AnalyserNode.getByteFrequencyData,
 * which is dB scaled to 0..255) and returns how much energy *increased* since the
 * previous frame. Drum hits and note attacks produce spikes; sustained sound ~0.
 *
 * Flux is averaged separately in a bass band and the rest of the spectrum, then
 * combined with extra weight on the bass. Without this, a quiet broadband hi-hat
 * (hundreds of bins, and loud-looking on a dB scale) outweighs a big kick drum
 * (a handful of bins), and the tracker locks onto the off-beats.
 */

export interface OnsetOptions {
  /** Only bins below this index are used. */
  maxBin: number;
  /** Bins counted as the bass band (8 bins ≈ 0–180 Hz with a 2048-point FFT at 44.1/48 kHz). */
  bassBins: number;
  /** Weight of the bass band relative to the rest of the spectrum. */
  bassWeight: number;
}

export class OnsetDetector {
  private prev: Float32Array | null = null;
  readonly opts: OnsetOptions;

  constructor(opts: Partial<OnsetOptions> = {}) {
    this.opts = { maxBin: 256, bassBins: 8, bassWeight: 3, ...opts };
  }

  /** Returns onset strength (roughly 0..1) for this spectrum frame. */
  push(spectrum: ArrayLike<number>): number {
    const n = Math.min(spectrum.length, this.opts.maxBin);
    if (!this.prev || this.prev.length !== n) {
      this.prev = new Float32Array(n);
      for (let i = 0; i < n; i++) this.prev[i] = spectrum[i];
      return 0;
    }
    const bassN = Math.min(this.opts.bassBins, n);
    let bass = 0;
    let rest = 0;
    for (let i = 0; i < n; i++) {
      const d = spectrum[i] - this.prev[i];
      if (d > 0) {
        if (i < bassN) bass += d;
        else rest += d;
      }
      this.prev[i] = spectrum[i];
    }
    bass /= Math.max(1, bassN) * 255;
    rest /= Math.max(1, n - bassN) * 255;
    return (this.opts.bassWeight * bass + rest) / (this.opts.bassWeight + 1);
  }

  reset(): void {
    this.prev = null;
  }
}
