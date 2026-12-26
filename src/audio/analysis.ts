/**
 * What the beat tracker needs from the sound, worked out from every sample: how
 * sharp the attacks are (onset strength), how loud it is (level), and its power
 * (for the Auto style). Runs on the audio thread (see soundWorklet.ts), which
 * keeps going when the page is busy, so no beat is missed; each result carries
 * the audio-clock time it describes.
 */

import { BeatSignals } from './onset';
import { ByteSpectrum } from './spectrum';

/** FFT size, as the AnalyserNode used before (2048: ~43 ms at 48 kHz). */
export const FFT_SIZE = 2048;
/** Samples between analyses (~16 ms at 48 kHz, like one look per screen refresh). A multiple of the 128-sample render quantum. */
export const HOP = 768;
/** Bins used for the level and onsets (bass to ~6 kHz at 48 kHz). */
export const LEVEL_BINS = 256;
/** Held spectrum level (0..255) below which input counts as silence. */
export const SILENCE_LEVEL = 4;
/** Per-second decay of the held level, so gaps between beats aren't mistaken for silence. */
export const LEVEL_DECAY = 0.4;
/** How often (s) to re-run tempo estimation. */
export const ESTIMATE_INTERVAL = 0.15;
/**
 * Where the bands of the sound's profile start and end, in bins (each ~23 Hz at
 * 48 kHz): bass, low and high mids, presence and treble, up to ~12 kHz. Roughly
 * an octave or more each, so a new instrument coming in shows in one or two.
 */
export const BAND_EDGES = [0, 4, 10, 24, 56, 128, 256, 512];
const PROFILE_BINS = BAND_EDGES[BAND_EDGES.length - 1];

export interface SoundFrame {
  /** Audio-clock time (s) of the middle of the sound analysed. */
  time: number;
  /** Onset strength, roughly 0..1: how sharply the sound rose, for finding the tempo. */
  onset: number;
  /** Onset strength with the bass weighted, roughly 0..1, for where the beats fall (on the kick drum, not the hi-hats). */
  accent: number;
  /** Level, 0..255 (average of the lower spectrum). */
  level: number;
  /** Mean square of the samples (power). */
  power: number;
  /** The sound's profile: the level (0..255, i.e. dB) of each band between BAND_EDGES. */
  bands: number[];
}

/**
 * Analyses waiting for the page. The page takes them each animation frame, but
 * a hidden page gets no animation frames while the audio thread carries on, so
 * only the most recent are kept: the tempo tracker only looks back 8 s anyway.
 */
export class FrameQueue {
  private frames: SoundFrame[] = [];

  constructor(private readonly keepSec = 10) {}

  add(frames: SoundFrame[]): void {
    this.frames.push(...frames);
    const latest = this.frames[this.frames.length - 1]?.time ?? 0;
    let old = 0;
    while (old < this.frames.length && this.frames[old].time < latest - this.keepSec) old++;
    if (old) this.frames.splice(0, old);
  }

  /** Everything waiting, oldest first; the queue is then empty. */
  take(): SoundFrame[] {
    const frames = this.frames;
    this.frames = [];
    return frames;
  }

  get length(): number {
    return this.frames.length;
  }
}

/** The level of each band between BAND_EDGES (average spectrum value, 0..255). */
export function bandProfile(spectrum: ArrayLike<number>): number[] {
  const out: number[] = [];
  for (let b = 0; b + 1 < BAND_EDGES.length; b++) {
    let sum = 0;
    for (let i = BAND_EDGES[b]; i < BAND_EDGES[b + 1]; i++) sum += spectrum[i] ?? 0;
    out.push(sum / (BAND_EDGES[b + 1] - BAND_EDGES[b]));
  }
  return out;
}

/** Average of the first `bins` spectrum bins (0..255): the input level right now. */
export function bandLevel(spectrum: ArrayLike<number>, bins: number): number {
  const n = Math.min(bins, spectrum.length);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += spectrum[i];
  return n > 0 ? sum / n : 0;
}

export class SoundAnalyser {
  private readonly spectrum = new ByteSpectrum(FFT_SIZE);
  private readonly bins = new Uint8Array(PROFILE_BINS);
  private readonly onsets = new BeatSignals();
  /** The last FFT_SIZE samples, oldest first (a ring buffer, unrolled for each analysis). */
  private readonly ring = new Float32Array(FFT_SIZE);
  private readonly window = new Float32Array(FFT_SIZE);
  private written = 0;
  private sinceLast = 0;

  constructor(readonly sampleRate: number) {}

  /**
   * Take the next block of samples (mono), the first of which is sample number
   * `startFrame` of the audio clock. Returns an analysis for every HOP samples.
   */
  push(samples: Float32Array, startFrame: number): SoundFrame[] {
    const frames: SoundFrame[] = [];
    for (let i = 0; i < samples.length; i++) {
      this.ring[this.written % FFT_SIZE] = samples[i];
      this.written++;
      this.sinceLast++;
      if (this.sinceLast >= HOP && this.written >= FFT_SIZE) {
        this.sinceLast = 0;
        frames.push(this.analyse((startFrame + i + 1 - FFT_SIZE / 2) / this.sampleRate));
      }
    }
    return frames;
  }

  /** Forget the sound so far (a new source starts). */
  reset(): void {
    this.onsets.reset();
    this.written = 0;
    this.sinceLast = 0;
  }

  private analyse(time: number): SoundFrame {
    const start = this.written % FFT_SIZE;
    let power = 0;
    for (let i = 0; i < FFT_SIZE; i++) {
      const v = this.ring[(start + i) % FFT_SIZE];
      this.window[i] = v;
      power += v * v;
    }
    const spectrum = this.spectrum.compute(this.window, PROFILE_BINS, this.bins);
    const lower = spectrum.subarray(0, LEVEL_BINS); // (the onset detector is tuned on these)
    return { time, ...this.onsets.push(lower), level: bandLevel(lower, LEVEL_BINS), power: power / FFT_SIZE, bands: bandProfile(spectrum) };
  }
}

/** When the silence now going on began, or null while there is sound. */
export function silenceSince(since: number | null, level: number, now: number): number | null {
  return level >= SILENCE_LEVEL ? null : (since ?? now);
}

/** Peak-hold level meter: jumps up instantly, decays slowly. */
export function heldLevel(prev: number, current: number, dt: number, decayPerSec: number): number {
  return Math.max(current, prev * Math.pow(decayPerSec, dt));
}
