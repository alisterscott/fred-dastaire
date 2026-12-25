/**
 * Clips that match the music's energy: when shuffling, quiet passages get the
 * calmer half of the clips and loud ones the livelier half.
 *
 * Quiet and loud are judged as Auto style judges them (how far the music is
 * below its loud parts), with the same thresholds, so calm clips arrive as the
 * dancer starts rocking. Clips are rated by `npm run clip-energy`; the halves
 * are by rank, so they stay even however the ratings spread.
 */

import { QUIET_ENTER, QUIET_EXIT } from './autoStyle';

export type Energy = 'calm' | 'lively';

/**
 * The kind of clip the music wants now: calm once it is QUIET_ENTER dB below
 * its loud parts, lively once it's back within QUIET_EXIT. In between, it keeps
 * what it wanted before (null: any clip).
 */
export function wantedEnergy(quietness: number, previous: Energy | null): Energy | null {
  if (quietness > QUIET_ENTER) return 'calm';
  if (quietness < QUIET_EXIT) return 'lively';
  return previous;
}

/**
 * Whether a clip rated `energy` suits what the music wants, among clips rated
 * `ratings`: calm clips are the lower half, lively the upper (a middle one is
 * both). Unrated clips (your own videos) suit anything.
 */
export function suits(energy: number | undefined, ratings: (number | undefined)[], want: Energy | null): boolean {
  if (want === null || energy === undefined) return true;
  const sorted = ratings.filter((r): r is number => r !== undefined).sort((a, b) => a - b);
  if (!sorted.length) return true;
  const mid = sorted.length / 2;
  const median = sorted.length % 2 ? sorted[Math.floor(mid)] : (sorted[mid - 1] + sorted[mid]) / 2;
  return want === 'calm' ? energy <= median : energy >= median;
}
