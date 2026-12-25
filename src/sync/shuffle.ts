/**
 * When to switch clips, and which clip comes next.
 *
 * Time is split into segments of a fixed number of bars. Each segment starts on a
 * bar line, and the clip shown in it starts from its own first beat, so every
 * cut lands on a downbeat.
 */

export class ShuffleSchedule {
  /** Beat (on a bar line) where the current segment began. */
  segmentStart = 0;

  constructor(
    public barsPerClip = 8,
    public beatsPerBar = 4,
  ) {}

  get segmentBeats(): number {
    return this.barsPerClip * this.beatsPerBar;
  }

  get segmentEnd(): number {
    return this.segmentStart + this.segmentBeats;
  }

  /** Start a fresh segment at the bar containing `beatPos` (e.g. when a clip is picked by hand). */
  restart(beatPos: number): void {
    this.segmentStart = Math.floor(beatPos / this.beatsPerBar) * this.beatsPerBar;
  }

  /** Start a fresh segment on beat `beat` (e.g. where the music moves into a new section). */
  restartAt(beat: number): void {
    this.segmentStart = beat;
  }

  /**
   * Move on to the segment containing `beatPos`. Returns true if a segment
   * boundary was crossed, which is when the caller should switch clips.
   */
  advance(beatPos: number): boolean {
    if (beatPos < this.segmentEnd) return false;
    const skipped = Math.floor((beatPos - this.segmentStart) / this.segmentBeats);
    this.segmentStart += skipped * this.segmentBeats;
    return true;
  }

  /** Beats since the segment began: where the current clip is in its dance. */
  localBeat(beatPos: number): number {
    return beatPos - this.segmentStart;
  }
}

/** A cut this soon (beats) after the last one would look like a stutter: a new section then just carries on. */
export const MIN_CUT_BEATS = 4;

/**
 * Whether to cut where a new section began on `beat`: when shuffling, not too
 * soon after the last cut, and only if the next clip is ready (otherwise the
 * cut would only jump back to the start of the clip on screen).
 */
export function cutsAtSection(beat: number, s: { shuffling: boolean; segmentStart: number; nextReady: boolean }): boolean {
  return s.shuffling && s.nextReady && beat - s.segmentStart >= MIN_CUT_BEATS;
}

/**
 * Pick a random clip from `pool`, never repeating `current` (unless it is the only
 * choice). Returns null for an empty pool.
 */
export function pickNext<T>(pool: T[], current: T | null, rand: () => number = Math.random): T | null {
  const others = pool.filter((x) => x !== current);
  const choices = others.length ? others : pool;
  if (!choices.length) return null;
  return choices[Math.min(choices.length - 1, Math.floor(rand() * choices.length))];
}

/**
 * Which clip is on screen and which comes next. Only these two need their
 * frames in memory, however many clips there are: the next one is decoded in
 * the background during the current segment, and everything else is freed.
 */
export class Rotation<T> {
  current: T | null = null;
  /** The clip to cut to at the next boundary (null when not shuffling). */
  planned: T | null = null;
  pool: T[] = [];
  /** Which clips suit the music now: plans pick from these, if there are any besides the current clip. */
  suits: (clip: T) => boolean = () => true;

  constructor(private rand: () => number = Math.random) {}

  /** Put `clip` on screen (picked by hand, or the first clip). */
  choose(clip: T, shuffling: boolean): void {
    this.current = clip;
    this.plan(shuffling);
  }

  /** Pick what comes next (a clip that suits the music, if one can), or nothing when not shuffling. */
  plan(shuffling: boolean): void {
    const fitting = this.pool.filter(this.suits);
    const choices = fitting.some((c) => c !== this.current) ? fitting : this.pool;
    const next = shuffling ? pickNext(choices, this.current, this.rand) : null;
    this.planned = next === this.current ? null : next;
  }

  /**
   * At a segment boundary: cut to the planned clip if its frames are ready
   * (otherwise keep dancing and try again next boundary). Returns the new clip,
   * or null if nothing changed.
   */
  advance(isReady: (clip: T) => boolean): T | null {
    if (this.planned === null || !isReady(this.planned)) return null;
    this.current = this.planned;
    this.plan(true);
    return this.current;
  }

  /** Clips whose frames should stay in memory. */
  keep(): Set<T> {
    const set = new Set<T>();
    if (this.current !== null) set.add(this.current);
    if (this.planned !== null) set.add(this.planned);
    return set;
  }
}
