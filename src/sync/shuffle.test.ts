import { describe, expect, it } from 'vitest';
import { MIN_CUT_BEATS, Rotation, ShuffleSchedule, cutsAtSection, pickNext } from './shuffle';
import { rng } from '../test/synth';

describe('ShuffleSchedule', () => {
  it('switches every N bars, exactly on the bar line', () => {
    const s = new ShuffleSchedule(2, 4); // 8-beat segments
    const switches: number[] = [];
    for (let beat = 0; beat < 40; beat += 0.07) {
      if (s.advance(beat)) switches.push(s.segmentStart);
    }
    expect(switches).toEqual([8, 16, 24, 32]);
  });

  it('starts each clip from its own first beat', () => {
    const s = new ShuffleSchedule(2, 4);
    s.advance(8.5);
    expect(s.localBeat(8.5)).toBeCloseTo(0.5);
  });

  it('restarts on the bar containing the current beat', () => {
    const s = new ShuffleSchedule(8, 4);
    s.restart(13.7);
    expect(s.segmentStart).toBe(12);
    expect(s.segmentEnd).toBe(44);
    expect(s.localBeat(13.7)).toBeCloseTo(1.7);
  });

  it('catches up if several segments pass at once, staying on the grid', () => {
    const s = new ShuffleSchedule(1, 4);
    expect(s.advance(13)).toBe(true);
    expect(s.segmentStart).toBe(12);
  });

  it('does nothing mid-segment', () => {
    const s = new ShuffleSchedule(4, 4);
    expect(s.advance(15.9)).toBe(false);
    expect(s.segmentStart).toBe(0);
  });

  it('follows a change of segment length', () => {
    const s = new ShuffleSchedule(8, 4);
    s.barsPerClip = 2;
    expect(s.advance(8)).toBe(true);
    expect(s.segmentStart).toBe(8);
  });

  it('can restart on any beat (a new section of the music), keeping its grid from there', () => {
    const s = new ShuffleSchedule(2, 4);
    s.restartAt(13);
    expect(s.localBeat(14.5)).toBe(1.5);
    expect(s.advance(20.9)).toBe(false);
    expect(s.advance(21)).toBe(true);
    expect(s.segmentStart).toBe(21);
  });
});

describe('cutsAtSection', () => {
  const now = { shuffling: true, segmentStart: 32, nextReady: true };

  it('cuts at a new section when shuffling and the next clip is ready', () => {
    expect(cutsAtSection(40, now)).toBe(true);
  });

  it(`not within ${MIN_CUT_BEATS} beats of the last cut, nor when not shuffling`, () => {
    expect(cutsAtSection(32 + MIN_CUT_BEATS - 1, now)).toBe(false);
    expect(cutsAtSection(32 + MIN_CUT_BEATS, now)).toBe(true);
    expect(cutsAtSection(40, { ...now, shuffling: false })).toBe(false);
  });

  it("not before the next clip has decoded: it would only jump back to the start of this one", () => {
    expect(cutsAtSection(40, { ...now, nextReady: false })).toBe(false);
  });
});

describe('pickNext', () => {
  it('never repeats the current clip', () => {
    const rand = rng(5);
    let current = 'a';
    for (let i = 0; i < 50; i++) {
      const next = pickNext(['a', 'b', 'c'], current, rand)!;
      expect(next).not.toBe(current);
      current = next;
    }
  });

  it('uses every clip over time', () => {
    const rand = rng(9);
    const seen = new Set<string>();
    let current = 'a';
    for (let i = 0; i < 50; i++) seen.add((current = pickNext(['a', 'b', 'c', 'd'], current, rand)!));
    expect(seen.size).toBe(4);
  });

  it('alternates with two clips', () => {
    expect(pickNext(['a', 'b'], 'a')).toBe('b');
    expect(pickNext(['a', 'b'], 'b')).toBe('a');
  });

  it('moves into the pool from a clip outside it', () => {
    expect(['a', 'b']).toContain(pickNext(['a', 'b'], 'metronome'));
  });

  it('copes with one or zero clips', () => {
    expect(pickNext(['a'], 'a')).toBe('a');
    expect(pickNext([], 'a')).toBeNull();
  });
});

describe('Rotation', () => {
  const pool = ['a', 'b', 'c', 'd', 'e', 'f'];
  const make = (seed = 3) => {
    const r = new Rotation<string>(rng(seed));
    r.pool = pool;
    return r;
  };

  it('keeps at most two clips in memory however many there are', () => {
    const r = make();
    r.choose('a', true);
    for (let i = 0; i < 100; i++) {
      r.advance(() => true);
      expect(r.keep().size).toBeLessThanOrEqual(2);
      expect(r.keep()).toContain(r.current);
    }
  });

  it('keeps only the current clip when not shuffling', () => {
    const r = make();
    r.choose('a', false);
    expect(r.planned).toBeNull();
    expect([...r.keep()]).toEqual(['a']);
    expect(r.advance(() => true)).toBeNull();
  });

  it('only cuts to a clip once its frames are ready', () => {
    const r = make();
    r.choose('a', true);
    const next = r.planned!;
    expect(r.advance(() => false)).toBeNull();
    expect(r.current).toBe('a');
    expect(r.planned).toBe(next); // still waiting for the same one
    expect(r.advance(() => true)).toBe(next);
  });

  it('plans a different clip from the one on screen, and visits them all', () => {
    const r = make(11);
    r.choose('a', true);
    const seen = new Set<string>(['a']);
    for (let i = 0; i < 60; i++) {
      expect(r.planned).not.toBe(r.current);
      seen.add(r.advance(() => true)!);
    }
    expect(seen.size).toBe(pool.length);
  });

  it('plans into the pool from a clip outside it (e.g. the test clip)', () => {
    const r = make();
    r.choose('metronome', true);
    expect(pool).toContain(r.planned);
  });

  it('has nothing to plan with a single clip', () => {
    const r = new Rotation<string>();
    r.pool = ['a'];
    r.choose('a', true);
    expect(r.planned).toBeNull();
  });
});
