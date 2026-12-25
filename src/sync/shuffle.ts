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
