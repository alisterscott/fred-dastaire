/**
 * Glues Web Audio to the pure tempo logic: each animation frame it reads a
 * spectrum, turns it into an onset strength, feeds the tempo tracker, and
 * advances the beat clock.
 */

import { OnsetDetector } from './onset';
import type { AudioSource } from './sources';
import { TempoTracker, type TempoEstimate } from '../sync/tempo';
import { BeatClock } from '../sync/beatClock';
import { EnergyTracker, meanSquare } from '../sync/autoStyle';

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
  /** How loud the music is now against its loud parts, for the Auto style. */
  readonly energy = new EnergyTracker();

  source: AudioSource | null = null;
  lastEstimate: TempoEstimate | null = null;
  /** Input level (0..255, peak-held), for the UI meter and the silence check. */
  level = 0;

  private spectrum: Uint8Array<ArrayBuffer>;
  private waveform: Float32Array<ArrayBuffer>;
  private lastEstimateAt = -Infinity;
  private lastTick: number | null = null;

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    // No smoothing: we want sharp attacks.
    this.analyser.smoothingTimeConstant = 0;
    this.spectrum = new Uint8Array(this.analyser.frequencyBinCount);
    this.waveform = new Float32Array(this.analyser.fftSize);
  }

  async use(open: (ctx: AudioContext) => Promise<AudioSource>): Promise<AudioSource> {
    // Start both while still handling the tap that asked for them: phones only let audio
    // start (and browsers only show permission prompts) in direct response to one.
    const resumed = this.ctx.resume();
    const src = await open(this.ctx);
    await resumed;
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
    this.energy.reset();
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
      const level = bandLevel(this.spectrum, LEVEL_BINS);
      this.level = heldLevel(this.level, level, dt, LEVEL_DECAY);
      if (this.level >= SILENCE_LEVEL) {
        // Silence isn't a quiet passage: only music counts towards loudness.
        this.analyser.getFloatTimeDomainData(this.waveform);
        this.energy.push(meanSquare(this.waveform), dt);
      }
      this.tempo.addSample(now, this.onsets.push(this.spectrum));

      if (now - this.lastEstimateAt >= ESTIMATE_INTERVAL) {
        this.lastEstimateAt = now;
        this.lastEstimate = this.level < SILENCE_LEVEL ? null : this.tempo.estimate();
        this.clock.update(this.lastEstimate, now);
      }
    } else {
      this.level = 0;
    }
    this.clock.advance(now);
  }
}

/** Average of the first `bins` spectrum bins (0..255): the input level right now. */
export function bandLevel(spectrum: ArrayLike<number>, bins: number): number {
  const n = Math.min(bins, spectrum.length);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += spectrum[i];
  return n > 0 ? sum / n : 0;
}

/** Peak-hold level meter: jumps up instantly, decays slowly. */
export function heldLevel(prev: number, current: number, dt: number, decayPerSec: number): number {
  return Math.max(current, prev * Math.pow(decayPerSec, dt));
}
