/**
 * Auto style: dance straight through (ping-pong) while the music is loud, and
 * rock gently back and forth in quiet passages. Changes only on a bar line, and
 * carries on from the frame on screen so the switch doesn't jump.
 *
 * Loudness is judged against the song itself (how far below its loud parts it is
 * now), so it works whatever the microphone or volume level.
 */

import { MODES, clipBeatFor, type Mode } from './choreo';

/** A style choice: one of the fixed modes, or Auto. */
export type Style = Mode | 'auto';

export const STYLES: { id: Style; label: string; hint: string }[] = [
  {
    id: 'auto',
    label: 'Auto (follows the music)',
    hint: 'Dances straight through when the music is loud, and rocks gently in quiet passages. Changes on a bar line.',
  },
  ...MODES,
];

/** Seconds over which the recent loudness is averaged. */
const RECENT_SECONDS = 2;
/**
 * For this long after starting, the recent loudness is a plain average of everything
 * heard (so one drum hit on the first frame can't skew it), and the loud level
 * just follows it.
 */
const SETTLE_SECONDS = 2 * RECENT_SECONDS;
/** How fast (dB per second) the remembered loud level sinks, so a song that stays quiet becomes its new normal after a few minutes. */
const LOUD_SINK_DB_PER_SEC = 0.04;
/** Rock once the music is this many dB below its loud parts... */
export const QUIET_ENTER = 6;
/** ...and dance through again once it is back within this many dB. */
export const QUIET_EXIT = 3;
/** Stay in a style for at least this many bars, so it doesn't flicker. */
export const MIN_BARS = 2;
const BEATS_PER_BAR = 4;

/** Power (mean square of the waveform) in decibels. */
export function powerDb(power: number): number {
  return 10 * Math.log10(power + 1e-12);
}

/** Mean square of a block of samples: its power. */
export function meanSquare(samples: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return samples.length > 0 ? sum / samples.length : 0;
}

/** Tracks how loud the music is now compared with its loud parts, from the power of each frame's waveform. */
export class EnergyTracker {
  /** Recent power, averaged over a couple of seconds. */
  private recentPower = 0;
  /** The music's loud level (dB): rises with the recent level at once, sinks slowly. */
  loudDb = -120;
  private frames = 0;
  private age = 0;

  push(power: number, dt: number): void {
    this.frames++;
    this.age += dt;
    if (this.age < SETTLE_SECONDS) {
      this.recentPower += (power - this.recentPower) / this.frames;
      this.loudDb = this.recentDb;
    } else {
      this.recentPower += (power - this.recentPower) * (1 - Math.exp(-dt / RECENT_SECONDS));
      this.loudDb = Math.max(this.recentDb, this.loudDb - LOUD_SINK_DB_PER_SEC * dt);
    }
  }

  /** Recent loudness in dB. */
  get recentDb(): number {
    return powerDb(this.recentPower);
  }

  /** How many dB below its loud parts the music is now (0 = as loud as it gets). */
  get quietness(): number {
    return this.loudDb - this.recentDb;
  }

  reset(): void {
    this.recentPower = this.frames = this.age = 0;
    this.loudDb = -120;
  }
}

/** The beat in the clip that a mode shows at a bar line, for carrying on from it. */
function startFor(mode: Mode, clipBeat: number, beats: number): number {
  // Rock drifts on one beat of footage per bar, so start it `clipBeat` bars in.
  if (mode === 'rock') return BEATS_PER_BAR * Math.min(Math.round(clipBeat), Math.max(0, beats - 1));
  return clipBeat;
}

export class AutoStyle {
  mode: Mode = 'pingpong';
  /** Beats taken off the clip's local beat, so a new style carries on where the last one was. */
  offset = 0;
  /** Local beat (a bar line) of the last change of style, or null if none yet in this segment. */
  switchedAt: number | null = null;
  private bar: number | null = null;
  private barsInMode = 0;

  /** A new segment (a clip picked or cut to): its footage starts from its first beat. */
  restart(): void {
    this.offset = 0;
    this.bar = null;
    this.switchedAt = null;
  }

  /**
   * Call every frame with the beat within the current clip's segment, the clip's
   * length in beats, and how quiet the music is (EnergyTracker.quietness).
   */
  update(localBeat: number, beats: number, quietness: number): void {
    const bar = Math.floor(localBeat / BEATS_PER_BAR);
    if (bar === this.bar) return;
    if (this.bar !== null && bar > this.bar) this.barsInMode += bar - this.bar;
    this.bar = bar;

    const want: Mode =
      this.mode === 'rock' ? (quietness < QUIET_EXIT ? 'pingpong' : 'rock') : quietness > QUIET_ENTER ? 'rock' : 'pingpong';
    if (want === this.mode || this.barsInMode < MIN_BARS) return;

    const barStart = bar * BEATS_PER_BAR;
    const shown = clipBeatFor(barStart - this.offset, beats, this.mode);
    this.offset = barStart - startFor(want, shown, beats);
    this.mode = want;
    this.barsInMode = 0;
    this.switchedAt = barStart;
  }

  /** The beat to look up in the clip (with `mode`) for a local beat. */
  clipBeat(localBeat: number): number {
    return localBeat - this.offset;
  }
}
