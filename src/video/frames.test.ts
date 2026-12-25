import { describe, expect, it } from 'vitest';
import { framesAt } from './frames';

describe('framesAt', () => {
  it('picks the frame whose time slot contains the time', () => {
    expect(framesAt(0.5 / 24, 24, 100)).toEqual({ a: 0, b: 1, mix: 0 });
    expect(framesAt(10.5 / 24, 24, 100).a).toBe(10);
  });

  it('blends halfway between frames', () => {
    expect(framesAt(11 / 24, 24, 100).mix).toBeCloseTo(0.5);
  });

  it('clamps to the ends', () => {
    expect(framesAt(-1, 24, 100)).toEqual({ a: 0, b: 1, mix: 0 });
    expect(framesAt(99, 24, 100)).toEqual({ a: 99, b: 99, mix: 0 });
  });
});
