/**
 * A smoothed, monotonic beat counter.
 *
 * Tempo estimates arrive a few times a second and jitter. The clock keeps a
 * continuous beat position that advances at the current tempo and is nudged
 * gradually towards each new estimate's phase, so the dancer never jumps.
 * When the music stops, it eases to a halt.
 */

import type { TempoEstimate } from './tempo';

export interface BeatClockOptions {
  /** Fraction of the tempo difference applied per accepted estimate. */
  tempoSmoothing: number;
  /** Relative tempo change treated as a genuine tempo change (needs confirming). */
  jumpThreshold: number;
  /** Consecutive agreeing estimates needed to accept a tempo jump. */
  jumpConfirmations: number;
  /** Fraction of the phase error corrected per estimate. */
  phaseGain: number;
  /** Estimates below this confidence are ignored. */
  minConfidence: number;
  /** Seconds without a usable estimate before slowing down. */
  silenceTimeout: number;
  /** Per-second easing rate towards a stop / towards full speed. */
  easeRate: number;
}

export const DEFAULT_CLOCK_OPTIONS: BeatClockOptions = {
  tempoSmoothing: 0.3,
  jumpThreshold: 0.08,
  jumpConfirmations: 3,
  phaseGain: 0.35,
  minConfidence: 0.1,
  silenceTimeout: 1.5,
  easeRate: 2,
};

export class BeatClock {
  readonly opts: BeatClockOptions;
  /** Continuous beat count. Integer values are beats. */
  position = 0;
  /** Current smoothed tempo, or 0 before the first estimate. */
  bpm = 0;
  /** 0 = stopped, 1 = running at full tempo. Eases in/out. */
  drive = 0;

  private time: number | null = null;
  private lastGoodEstimate = -Infinity;
  private pendingCorrection = 0;
  private jumpCandidate = 0;
  private jumpCount = 0;

  constructor(opts: Partial<BeatClockOptions> = {}) {
    this.opts = { ...DEFAULT_CLOCK_OPTIONS, ...opts };
  }

  /** Time of the last advance(), i.e. the moment `position` refers to. */
  get lastTime(): number {
    return this.time ?? 0;
  }

  /** The beat position at `time` (s), near the last advance: where a sound heard then falls in the beat. */
  positionAt(time: number): number {
    return this.position + (((time - this.lastTime) * this.bpm) / 60) * this.drive;
  }

  get phase(): number {
    return this.position - Math.floor(this.position);
  }

  /** Advance to `now` (seconds). Call every frame. */
  advance(now: number): void {
    if (this.time === null) {
      this.time = now;
      return;
    }
    // No small cap on dt: after a stall (busy machine, background decoding) the
    // clock must jump forwards to stay in time. Capping it made the clock lose
    // time and then visibly race to catch up via phase corrections. The 5 s cap
    // only guards against returning to a long-hidden tab.
    const dt = Math.max(0, Math.min(now - this.time, 5));
    this.time = now;

    const target = this.bpm > 0 && now - this.lastGoodEstimate < this.opts.silenceTimeout ? 1 : 0;
    const k = Math.min(1, dt * this.opts.easeRate);
    this.drive += (target - this.drive) * k;
    if (this.drive < 1e-3 && target === 0) this.drive = 0;

    const step = (this.bpm / 60) * dt * this.drive;
    // Spread phase corrections over ~1/4 s (scaled by drive so a stopped clock stays
    // still), but never let them run the clock backwards.
    const c = this.pendingCorrection * Math.min(1, dt * 4) * this.drive;
    const applied = Math.max(c, -step * 0.9);
    this.pendingCorrection -= applied;
    this.position += step + applied;
  }

  /** Feed a tempo estimate taken at time `now`. */
  update(est: TempoEstimate | null, now: number): void {
    if (!est || est.confidence < this.opts.minConfidence || !isFinite(est.bpm)) return;
    this.lastGoodEstimate = now;

    // First estimate, or the first after the clock has come to a stop (e.g. a new
    // song after a pause): adopt it outright rather than smoothing from the old
    // song's tempo, which made the dancer start at the wrong speed.
    if (this.bpm === 0 || this.drive === 0) {
      this.bpm = est.bpm;
      this.jumpCount = 0;
      this.alignPhase(est, now, 1);
      return;
    }

    const ratio = est.bpm / this.bpm;
    if (Math.abs(ratio - 1) > this.opts.jumpThreshold) {
      // Big change: only accept once it's been seen consistently.
      if (this.jumpCount > 0 && Math.abs(est.bpm / this.jumpCandidate - 1) < this.opts.jumpThreshold) {
        this.jumpCount++;
      } else {
        this.jumpCandidate = est.bpm;
        this.jumpCount = 1;
      }
      if (this.jumpCount >= this.opts.jumpConfirmations) {
        this.bpm = est.bpm;
        this.jumpCount = 0;
        this.alignPhase(est, now, 1);
      }
      return;
    }

    this.jumpCount = 0;
    this.bpm += (est.bpm - this.bpm) * this.opts.tempoSmoothing;
    this.alignPhase(est, now, this.opts.phaseGain);
  }

  private alignPhase(est: TempoEstimate, now: number, gain: number): void {
    const beatsSince = ((now - est.beatTime) * est.bpm) / 60;
    const target = beatsSince - Math.floor(beatsSince);
    const current = this.phase + this.pendingCorrection;
    let err = target - (current - Math.floor(current));
    // Wrap to [-0.5, 0.5): correct whichever way is shorter.
    err -= Math.round(err);
    this.pendingCorrection += err * gain;
  }
}
