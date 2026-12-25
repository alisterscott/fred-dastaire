/**
 * Maps the music's beat position to a time in the dance clip.
 *
 * The clip has its own tempo (the tempo Fred is dancing to) and a time of its
 * first beat. One music beat always moves the clip by one *clip* beat, which is
 * what makes the dancer speed up or slow down to match the music.
 */

export interface ClipTiming {
  /** Usable duration of the clip in seconds. */
  duration: number;
  /** Tempo the dancer is moving at in the original footage. */
  bpm: number;
  /** Time (s) of the first beat in the clip. */
  firstBeat: number;
}

export type Mode = 'loop' | 'pingpong' | 'rock';

/** The dance styles, with a one-line description of each for the page. They apply to every clip. */
export const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: 'loop', label: 'Loop', hint: 'Plays each clip forwards, then jumps back to its start.' },
  { id: 'pingpong', label: 'Ping-pong', hint: 'Plays each clip forwards to the end, then backwards.' },
  { id: 'rock', label: 'Rock back and forth', hint: 'Rocks back and forth on every beat, drifting slowly on through the clip.' },
];

export function clipBeatLength(clip: ClipTiming): number {
  return 60 / clip.bpm;
}

/** Whole beats of dancing available in the clip (at least 1). */
export function clipBeatCount(clip: ClipTiming): number {
  return Math.max(1, Math.floor(((clip.duration - clip.firstBeat) * clip.bpm) / 60));
}

/** Clip-beat position (0..clipBeatCount) for a given music beat position. */
export function clipBeatFor(beatPos: number, beats: number, mode: Mode, beatsPerBar = 4): number {
  switch (mode) {
    case 'loop':
      return mod(beatPos, beats);
    case 'pingpong':
      return beats < 2 ? mod(beatPos, beats) : bounce(beatPos, beats);
    case 'rock': {
      // The dancer rocks forwards on even beats and backwards on odd beats, across
      // one beat of footage (like scratching a record), while drifting on through
      // the clip by one beat of footage per bar. Both parts are continuous, so it
      // never jumps; the drift turns round at the end of the clip like ping-pong.
      const whole = Math.floor(beatPos);
      const frac = beatPos - whole;
      const rock = mod(whole, 2) === 0 ? frac : 1 - frac;
      return bounce(beatPos / beatsPerBar, beats - 1) + rock;
    }
  }
}

/** Time in the clip (seconds) to show for a music beat position. */
export function clipTimeFor(beatPos: number, clip: ClipTiming, mode: Mode): number {
  const b = clipBeatFor(beatPos, clipBeatCount(clip), mode);
  return Math.min(clip.duration, clip.firstBeat + b * clipBeatLength(clip));
}

/** Playback speed relative to the original footage (for display). */
export function speedRatio(musicBpm: number, clip: ClipTiming): number {
  return musicBpm / clip.bpm;
}

/** Goes 0 → n → 0 → n ... as x rises: a continuous back-and-forth over 0..n. */
export function bounce(x: number, n: number): number {
  if (n <= 0) return 0;
  const b = mod(x, 2 * n);
  return b <= n ? b : 2 * n - b;
}

export function mod(x: number, m: number): number {
  return ((x % m) + m) % m;
}
