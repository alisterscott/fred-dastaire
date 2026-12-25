import { describe, expect, it } from 'vitest';
import { QUIET_ENTER, QUIET_EXIT } from './autoStyle';
import { suits, wantedEnergy } from './energyMatch';
import { Rotation } from './shuffle';
import { rng } from '../test/synth';

describe('wantedEnergy', () => {
  it('wants calm clips in quiet passages and lively ones when the music is loud, like Auto style', () => {
    expect(wantedEnergy(QUIET_ENTER + 1, null)).toBe('calm');
    expect(wantedEnergy(QUIET_EXIT - 1, null)).toBe('lively');
  });

  it("in between, keeps what it wanted, so it doesn't flicker (and wants any clip to begin with)", () => {
    const between = (QUIET_ENTER + QUIET_EXIT) / 2;
    expect(wantedEnergy(between, 'calm')).toBe('calm');
    expect(wantedEnergy(between, 'lively')).toBe('lively');
    expect(wantedEnergy(between, null)).toBe(null);
  });
});

describe('suits', () => {
  const ratings = [14, 20, 53, 65, 67, 79, 86, 110];

  it('splits the clips into a calmer and a livelier half, by rank', () => {
    expect(ratings.filter((r) => suits(r, ratings, 'calm'))).toEqual([14, 20, 53, 65]);
    expect(ratings.filter((r) => suits(r, ratings, 'lively'))).toEqual([67, 79, 86, 110]);
  });

  it('counts the middle clip of an odd number as both', () => {
    const odd = [1, 2, 3, 4, 5];
    expect(odd.filter((r) => suits(r, odd, 'calm'))).toEqual([1, 2, 3]);
    expect(odd.filter((r) => suits(r, odd, 'lively'))).toEqual([3, 4, 5]);
  });

  it('lets any clip through when the music wants any, and unrated clips (your own videos) always', () => {
    expect(ratings.every((r) => suits(r, ratings, null))).toBe(true);
    expect(suits(undefined, ratings, 'calm')).toBe(true);
    expect(suits(50, [undefined], 'calm')).toBe(true);
  });
});

describe('Rotation with clips that suit the music', () => {
  it('plans only clips that suit, never repeating the current one', () => {
    const r = new Rotation<number>(rng(3));
    r.pool = [1, 2, 3, 4, 5, 6];
    r.suits = (c) => c <= 3;
    r.choose(1, true);
    for (let i = 0; i < 30; i++) {
      expect([1, 2, 3]).toContain(r.planned);
      expect(r.planned).not.toBe(r.current);
      r.advance(() => true);
    }
  });

  it('falls back to any clip when none suits besides the one on screen', () => {
    const r = new Rotation<number>(rng(3));
    r.pool = [1, 2, 3];
    r.suits = (c) => c === 1;
    r.choose(1, true);
    expect([2, 3]).toContain(r.planned);
  });
});
