import { describe, expect, it } from 'vitest';
import { BeatClock } from './beatClock';

/** Simulate a clock receiving perfect estimates for a steady tempo. */
function run(clock: BeatClock, bpm: number, from: number, to: number, beatTime = 0, fps = 60) {
  const positions: number[] = [];
  for (let t = from; t < to; t += 1 / fps) {
    clock.advance(t);
    if (Math.round(t * fps) % 6 === 0) clock.update({ bpm, beatTime, confidence: 0.8 }, t);
    positions.push(clock.position);
  }
  return positions;
}

describe('BeatClock', () => {
  it('counts beats at the estimated tempo once running', () => {
    const clock = new BeatClock();
    run(clock, 120, 0, 2);
    const start = clock.position;
    run(clock, 120, 2, 12);
    // 10 s at 120 BPM = 20 beats.
    expect(clock.position - start).toBeCloseTo(20, 0);
  });

  it('locks its phase to the beats', () => {
    const clock = new BeatClock();
    run(clock, 120, 0, 8, 0.1);
    // At t≈8, the last beat was at 7.6 (0.1 + n*0.5), so phase ≈ 0.8.
    const phase = clock.phase;
    const expected = ((8 - 0.1) * 2) % 1;
    const err = Math.abs(phase - expected);
    expect(Math.min(err, 1 - err)).toBeLessThan(0.1);
  });

  it('never runs backwards', () => {
    const clock = new BeatClock();
    run(clock, 120, 0, 3, 0);
    // Shift the beat phase abruptly; the clock must still be monotonic.
    const positions = run(clock, 120, 3, 6, 0.2);
    for (let i = 1; i < positions.length; i++) expect(positions[i]).toBeGreaterThanOrEqual(positions[i - 1]);
  });

  it('ignores a one-off wild estimate but accepts a sustained tempo change', () => {
    const clock = new BeatClock();
    run(clock, 100, 0, 5);
    clock.update({ bpm: 160, beatTime: 0, confidence: 0.9 }, 5);
    expect(clock.bpm).toBeCloseTo(100, 0);
    run(clock, 160, 5, 7);
    expect(clock.bpm).toBeCloseTo(160, 0);
  });

  it('ignores low-confidence estimates', () => {
    const clock = new BeatClock();
    clock.update({ bpm: 120, beatTime: 0, confidence: 0.01 }, 0);
    expect(clock.bpm).toBe(0);
  });

  it('eases to a stop when estimates stop arriving', () => {
    const clock = new BeatClock();
    run(clock, 120, 0, 4);
    expect(clock.drive).toBeGreaterThan(0.9);
    for (let t = 4; t < 10; t += 1 / 60) clock.advance(t);
    expect(clock.drive).toBe(0);
    const p = clock.position;
    clock.advance(10.5);
    expect(clock.position).toBe(p);
  });

  it('keeps time through a stalled frame instead of falling behind', () => {
    // Regression: dt was capped at 0.25 s, so a 0.6 s stall lost beats that
    // phase correction then had to make up with a visible speed-up.
    const clock = new BeatClock();
    run(clock, 120, 0, 4);
    const before = clock.position;
    clock.advance(4.6); // no frames for 0.6 s
    expect(clock.position - before).toBeCloseTo(1.2, 1); // 0.6 s at 2 beats/s
  });

  it('adopts a new tempo straight away after coming to a stop', () => {
    // Regression: a new song after a pause started at the old song's tempo
    // until enough estimates confirmed the change.
    const clock = new BeatClock();
    run(clock, 100, 0, 4);
    for (let t = 4; t < 10; t += 1 / 60) clock.advance(t); // silence: clock stops
    expect(clock.drive).toBe(0);
    clock.update({ bpm: 140, beatTime: 10, confidence: 0.8 }, 10);
    expect(clock.bpm).toBe(140);
  });
});

describe('positionAt', () => {
  it('gives the beat position at a time near the last advance, at the current tempo', () => {
    const clock = new BeatClock();
    clock.update({ bpm: 120, beatTime: 0, confidence: 1 }, 0);
    for (let t = 0; t <= 3; t += 0.01) clock.advance(t);
    const now = clock.position;
    expect(clock.positionAt(clock.lastTime)).toBe(now);
    expect(clock.positionAt(clock.lastTime - 0.25)).toBeCloseTo(now - 0.5 * clock.drive, 6); // half a beat at 120 BPM
  });
});
