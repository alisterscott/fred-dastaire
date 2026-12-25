import { describe, expect, it } from 'vitest';
import { clipBeatCount, clipBeatFor, clipTimeFor, speedRatio, type ClipTiming } from './choreo';

const clip: ClipTiming = { duration: 5, bpm: 120, firstBeat: 0.5 };

describe('choreography', () => {
  it('counts whole beats available in the clip', () => {
    expect(clipBeatCount(clip)).toBe(9); // (5 - 0.5) s at 2 beats/s
  });

  it('one music beat moves the clip by one clip beat', () => {
    expect(clipTimeFor(0, clip, 'loop')).toBeCloseTo(0.5);
    expect(clipTimeFor(1, clip, 'loop')).toBeCloseTo(1.0);
    expect(clipTimeFor(2.5, clip, 'loop')).toBeCloseTo(1.75);
  });

  it('loop wraps back to the first beat', () => {
    expect(clipBeatFor(9, 9, 'loop')).toBeCloseTo(0);
    expect(clipBeatFor(10.5, 9, 'loop')).toBeCloseTo(1.5);
  });

  it('ping-pong plays forwards then backwards without jumping', () => {
    expect(clipBeatFor(8, 9, 'pingpong')).toBeCloseTo(8);
    expect(clipBeatFor(9, 9, 'pingpong')).toBeCloseTo(9);
    expect(clipBeatFor(10, 9, 'pingpong')).toBeCloseTo(8);
    expect(clipBeatFor(18, 9, 'pingpong')).toBeCloseTo(0);
  });

  it('rock goes forwards on even beats and backwards on odd beats, drifting on a beat per bar', () => {
    expect(clipBeatFor(0, 9, 'rock')).toBeCloseTo(0);
    expect(clipBeatFor(1, 9, 'rock')).toBeCloseTo(1.25); // forwards a beat, plus a quarter beat of drift
    expect(clipBeatFor(2, 9, 'rock')).toBeCloseTo(0.5); // back a beat
    expect(clipBeatFor(3, 9, 'rock')).toBeCloseTo(1.75);
    expect(clipBeatFor(4, 9, 'rock')).toBeCloseTo(1); // the next bar starts a beat further on
    expect(clipBeatFor(1.5, 9, 'rock')).toBeGreaterThan(clipBeatFor(1.9, 9, 'rock')); // moving backwards on an odd beat
  });

  it('rock turns round at the end of the clip instead of jumping back to the start', () => {
    // 9 beats: the drift reaches 8 after 8 bars (32 beats), then comes back.
    expect(clipBeatFor(32, 9, 'rock')).toBeCloseTo(8);
    expect(clipBeatFor(36, 9, 'rock')).toBeCloseTo(7);
    expect(clipBeatFor(64, 9, 'rock')).toBeCloseTo(0);
  });

  it.each(['loop', 'pingpong', 'rock'] as const)('%s stays inside the clip and is continuous', (mode) => {
    let prev = clipTimeFor(0, clip, mode);
    for (let b = 0; b < 60; b += 0.01) {
      const t = clipTimeFor(b, clip, mode);
      expect(t).toBeGreaterThanOrEqual(clip.firstBeat - 1e-9);
      expect(t).toBeLessThanOrEqual(clip.duration);
      // Only 'loop' jumps (back to the start); ping-pong and rock never do.
      if (mode !== 'loop') expect(Math.abs(t - prev)).toBeLessThan(0.05);
      prev = t;
    }
  });

  it('reports speed relative to the original footage', () => {
    expect(speedRatio(150, clip)).toBeCloseTo(1.25);
  });
});
