/**
 * Finds where the music moves into a new section (verse to chorus, a breakdown,
 * the band coming back in), as it plays, so the shuffle can cut there.
 *
 * Each beat, the sound's profile (the level of each band, from bass to treble)
 * is averaged and compared with the beats before it: how far it is from their
 * average, measured against how much they varied among themselves (a kick on
 * one beat and a snare on the next is normal; a new instrument isn't). A beat
 * that stands out clearly begins a new section. A sound that changes gradually
 * (a crescendo) doesn't, because each beat is close to the ones just before.
 *
 * It answers about a beat late, once that beat has been heard; a one-beat fill
 * may count, but fills come just before a new section anyway. When the tempo
 * jumps (a new song, or the tracker switching between double and half time),
 * the beats change length, so it starts afresh.
 */

/** Beats of the section so far that a new beat is compared with. */
export const HISTORY_BEATS = 8;
/** Beats after a new section begins before another can: sections are longer than this. */
export const MIN_SECTION_BEATS = 16;
/** How far a beat must stand out (root mean square of its bands' distances, in spreads). */
export const THRESHOLD = 3;
/** The smallest spread a band is measured in (0..255 levels, ~0.27 dB each): steady bands would make any wobble look huge. */
const MIN_SPREAD = 4;
/** A tempo change bigger than this (relative) starts afresh. */
const TEMPO_JUMP = 0.08;

export class SectionDetector {
  /** How far the last beat stood out (for tuning and debugging). */
  lastScore = 0;
  /** The beat being collected, and the sum of its profiles. */
  private beat: number | null = null;
  private sum: number[] = [];
  private count = 0;
  /** Profiles of the section's beats so far (the last HISTORY_BEATS). */
  private history: number[][] = [];
  private beatsInSection = 0;
  private bpm = 0;

  /**
   * Add the sound's profile `bands` heard at beat position `beat`, at tempo `bpm`.
   * Returns the beat a new section began on, once that beat is complete, or null.
   */
  push(beat: number, bands: ArrayLike<number>, bpm: number): number | null {
    if (Math.abs(bpm / this.bpm - 1) > TEMPO_JUMP) this.reset();
    this.bpm = bpm;
    let index = Math.floor(beat);
    let found: number | null = null;
    // A frame placed a hair before the beat being collected (the clock nudging its phase): count it in that beat.
    if (this.beat !== null && index < this.beat) index = this.beat;
    if (this.beat !== null && index !== this.beat) {
      // The next beat: judge the one just finished. (After a gap, start again.)
      if (index === this.beat + 1) found = this.finish(this.beat);
      else this.reset();
      this.sum = [];
      this.count = 0;
    }
    this.beat = index;
    for (let i = 0; i < bands.length; i++) this.sum[i] = (this.sum[i] ?? 0) + bands[i];
    this.count++;
    return found;
  }

  reset(): void {
    this.beat = null;
    this.sum = [];
    this.count = 0;
    this.history = [];
    this.beatsInSection = 0;
    this.lastScore = 0;
  }

  private finish(beat: number): number | null {
    const profile = this.sum.map((v) => v / this.count);
    const isNew = this.history.length >= HISTORY_BEATS && this.beatsInSection >= MIN_SECTION_BEATS && this.standsOut(profile) > THRESHOLD;
    if (isNew) {
      this.history = [];
      this.beatsInSection = 0;
    }
    this.history.push(profile);
    if (this.history.length > HISTORY_BEATS) this.history.shift();
    this.beatsInSection++;
    return isNew ? beat : null;
  }

  /** How far `profile` is from the recent beats, in their spreads (root mean square over the bands). */
  private standsOut(profile: number[]): number {
    const n = this.history.length;
    let sum = 0;
    for (let i = 0; i < profile.length; i++) {
      const mean = this.history.reduce((a, h) => a + h[i], 0) / n;
      const spread = Math.sqrt(this.history.reduce((a, h) => a + (h[i] - mean) ** 2, 0) / n);
      sum += ((profile[i] - mean) / Math.max(spread, MIN_SPREAD)) ** 2;
    }
    this.lastScore = Math.sqrt(sum / profile.length);
    return this.lastScore;
  }
}
