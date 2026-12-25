/**
 * The byte spectrum an AnalyserNode gives (getByteFrequencyData), computed the
 * way the Web Audio spec defines it, so the onset detector's tuning carries over
 * to the audio thread, where there is no AnalyserNode: Blackman window, FFT,
 * magnitude over N, dB, then 0..255 between minDecibels and maxDecibels (the
 * defaults, -100 and -30), with no smoothing (smoothingTimeConstant 0).
 */

const MIN_DB = -100;
const MAX_DB = -30;

export class ByteSpectrum {
  private readonly window: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly reversed: Uint32Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;

  /** `size` is the FFT size (a power of two, like AnalyserNode.fftSize). */
  constructor(readonly size: number) {
    if (size & (size - 1)) throw new Error('FFT size must be a power of two');
    // Blackman window, alpha 0.16.
    this.window = Float64Array.from({ length: size }, (_, n) => 0.42 - 0.5 * Math.cos((2 * Math.PI * n) / size) + 0.08 * Math.cos((4 * Math.PI * n) / size));
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
    const bits = Math.log2(size);
    this.reversed = Uint32Array.from({ length: size }, (_, i) => {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      return r;
    });
    this.cos = Float64Array.from({ length: size / 2 }, (_, k) => Math.cos((-2 * Math.PI * k) / size));
    this.sin = Float64Array.from({ length: size / 2 }, (_, k) => Math.sin((-2 * Math.PI * k) / size));
  }

  /** The first `bins` bins (0..255) for `size` samples of sound, oldest first. */
  compute(samples: ArrayLike<number>, bins: number, out = new Uint8Array(bins)): Uint8Array {
    const n = this.size;
    const { re, im, window, reversed } = this;
    for (let i = 0; i < n; i++) {
      re[reversed[i]] = samples[i] * window[i];
      im[reversed[i]] = 0;
    }
    // Iterative radix-2 FFT.
    for (let len = 2; len <= n; len *= 2) {
      const half = len / 2;
      const step = n / len;
      for (let start = 0; start < n; start += len) {
        for (let k = 0; k < half; k++) {
          const c = this.cos[k * step];
          const s = this.sin[k * step];
          const a = start + k;
          const b = a + half;
          const tr = re[b] * c - im[b] * s;
          const ti = re[b] * s + im[b] * c;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
    const scale = 255 / (MAX_DB - MIN_DB);
    for (let k = 0; k < bins; k++) {
      const magnitude = Math.hypot(re[k], im[k]) / n;
      const db = magnitude > 0 ? 20 * Math.log10(magnitude) : -Infinity;
      out[k] = Math.max(0, Math.min(255, Math.floor(scale * (db - MIN_DB))));
    }
    return out;
  }
}
