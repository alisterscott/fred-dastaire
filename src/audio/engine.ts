/**
 * Glues Web Audio to the pure tempo logic: each animation frame it reads a
 * spectrum, turns it into an onset strength, feeds the tempo tracker, and
 * advances the beat clock.
 */

import { OnsetDetector } from './onset';
import type { AudioSource } from './sources';
import { TempoTracker, type TempoEstimate } from '../sync/tempo';
import { BeatClock } from '../sync/beatClock';

/** Held spectrum level (0..255) below which input counts as silence. */
const SILENCE_LEVEL = 4;
/** Bins used for the level (bass to ~6 kHz at 48 kHz; higher bins are mostly empty). */
const LEVEL_BINS = 256;
/** Per-second decay of the held level, so gaps between beats aren't mistaken for silence. */
const LEVEL_DECAY = 0.4;
/** How often (s) to re-run tempo estimation. */
const ESTIMATE_INTERVAL = 0.15;

export class AudioEngine {
  readonly ctx: AudioContext;
  readonly analyser: AnalyserNode;
  readonly onsets = new OnsetDetector();
  readonly tempo = new TempoTracker();
  readonly clock = new BeatClock();

  source: AudioSource | null = null;
  lastEstimate: TempoEstimate | null = null;
  /** Latest onset strength and input level, for the UI meter. */
  onset = 0;
  level = 0;

  private spectrum: Uint8Array<ArrayBuffer>;
  private lastEstimateAt = -Infinity;
  private lastTick: number | null = null;

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    // No smoothing: we want sharp attacks.
    this.analyser.smoothingTimeConstant = 0;
    this.spectrum = new Uint8Array(this.analyser.frequencyBinCount);
  }

  async use(open: (ctx: AudioContext) => Promise<AudioSource>): Promise<AudioSource> {
    await this.ctx.resume();
    const src = await open(this.ctx);
    this.stop();
    src.node.connect(this.analyser);
    this.source = src;
    return src;
  }

  stop(): void {
    this.source?.stop();
    this.source = null;
    this.onsets.reset();
    this.tempo.reset();
    this.lastEstimate = null;
    this.level = 0;
  }

  /** Audio-clock time, shifted back by half the FFT window (when the analysed sound happened). */
  get now(): number {
    return this.ctx.currentTime - this.analyser.fftSize / this.ctx.sampleRate / 2;
  }

  tick(): void {
    const now = this.now;
    const dt = this.lastTick === null ? 0 : Math.max(0, now - this.lastTick);
    this.lastTick = now;
    if (this.source) {
      this.analyser.getByteFrequencyData(this.spectrum);
      this.level = heldLevel(this.level, this.spectrum, LEVEL_BINS, dt, LEVEL_DECAY);
      this.onset = this.onsets.push(this.spectrum);
      this.tempo.addSample(now, this.onset);

      if (now - this.lastEstimateAt >= ESTIMATE_INTERVAL) {
        this.lastEstimateAt = now;
        this.lastEstimate = this.level < SILENCE_LEVEL ? null : this.tempo.estimate();
        this.clock.update(this.lastEstimate, now);
      }
    } else {
      this.level = 0;
      this.onset = 0;
    }
    this.clock.advance(now);
  }
}

/** Peak-hold level meter: jumps up instantly, decays slowly. */
export function heldLevel(prev: number, spectrum: ArrayLike<number>, bins: number, dt: number, decayPerSec: number): number {
  const n = Math.min(bins, spectrum.length);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += spectrum[i];
  const current = n > 0 ? sum / n : 0;
  return Math.max(current, prev * Math.pow(decayPerSec, dt));
}
