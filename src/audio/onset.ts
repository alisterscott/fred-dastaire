/**
 * Spectral-flux onset detector.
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
