import { describe, expect, it } from 'vitest';
import { PERIOD_SEC, RANGE_SEC, SETTLE_SEC, SessionStats, duration, statsLines, type StatsReading } from './stats';

const quiet: StatsReading = { listening: false, live: false, bpm: 0, clipsMB: 0, clips: 0, heapMB: null };
const dancing: StatsReading = { listening: true, live: true, bpm: 120, clipsMB: 300, clips: 2, heapMB: null };

/** Run frames every `interval` ms for `sec` seconds; `skip(i)` leaves frame i out (a dropped frame). Returns the last frame's time. */
function run(stats: SessionStats, from: number, sec: number, interval: number, r: StatsReading | ((t: number) => StatsReading), skip = (_i: number) => false) {
  let drawn = from;
  const count = Math.round((sec * 1000) / interval);
  for (let i = 1; i <= count; i++) {
    const t = from + i * interval;
    if (skip(i)) continue;
    stats.frame(t, 2, typeof r === 'function' ? r(t) : r);
    drawn = t;
  }
  return drawn;
}

describe('session stats', () => {
  it('measure the frame rate, at 60 or (in low power mode) 30 fps, with nothing dropped', () => {
    for (const interval of [1000 / 60, 1000 / 30]) {
      const stats = new SessionStats(0);
      const end = run(stats, 0, 5, interval, quiet);
      const s = stats.summary(end);
      expect(s.fps).toBeCloseTo(1000 / interval, 0);
      expect(s.droppedShare).toBe(0);
      expect(s.stalls).toBe(0);
    }
  });

  it('count dropped frames and stalls you would see', () => {
    const stats = new SessionStats(0);
    let t = run(stats, 0, 2, 1000 / 60, quiet);
    t = run(stats, t, 10, 1000 / 60, quiet, (i) => i % 10 === 0); // one in ten missed
    t += 250; // a quarter-second stall
    stats.frame(t, 2, quiet);
    const s = stats.summary(t);
    expect(s.droppedShare).toBeGreaterThan(0.09);
    expect(s.droppedShare).toBeLessThan(0.13);
    expect(s.stalls).toBe(1);
    expect(s.worstStallMs).toBeCloseTo(250);
  });

  it('ignore time the page was hidden', () => {
    const stats = new SessionStats(0);
    let t = run(stats, 0, 2, 1000 / 60, dancing);
    t += 60_000; // hidden for a minute: no frames
    t = run(stats, t, 2, 1000 / 60, dancing);
    const s = stats.summary(t);
    expect(s.stalls).toBe(0);
    expect(s.droppedShare).toBe(0);
    expect(s.listeningSec).toBeCloseTo(4, 0);
    expect(s.sessionSec).toBeCloseTo(64, 0);
    expect(s.periods[0].fps).toBeCloseTo(60, 0);
  });

  it('report the time spent on each frame', () => {
    const stats = new SessionStats(0);
    let t = 0;
    for (let i = 1; i <= 130; i++) stats.frame((t = i * 16), i === 100 ? 12 : 2, quiet); // (a second's results come at its end)
    const s = stats.summary(t);
    expect(s.workMs).toBeGreaterThan(2);
    expect(s.workMs).toBeLessThan(3);
    expect(s.maxWorkMs).toBe(12);
  });

  it('give the tempo range over the last few minutes, and count the beat being lost', () => {
    const stats = new SessionStats(0);
    let t = run(stats, 0, 60, 50, { ...dancing, bpm: 110 }); // an earlier song, long ago
    t = run(stats, t, RANGE_SEC, 50, (time) => ({ ...dancing, bpm: 120 + Math.sin(time / 1000) }));
    t = run(stats, t, 1, 50, { ...dancing, live: false }); // lost it...
    t = run(stats, t, 1, 50, dancing); // ...and found it again
    t = run(stats, t, 1, 50, { ...dancing, live: false, listening: false }); // music stopped: not lost
    const s = stats.summary(t);
    expect(s.bpmRange![0]).toBeGreaterThan(118.9);
    expect(s.bpmRange![1]).toBeLessThan(121.1);
    expect(s.beatLost).toBe(1);
    expect(s.live).toBe(false);
  });

  it('leave out the few seconds each time the dancer starts following while the tempo settles', () => {
    const stats = new SessionStats(0);
    // Homing in from 141 at the start, and again after losing the beat.
    const settling = (since: number) => (time: number) => ({ ...dancing, bpm: Math.min(145, 141 + (time - since) / 1000) });
    let t = run(stats, 0, 60, 50, settling(0));
    t = run(stats, t, 1, 50, { ...dancing, live: false });
    t = run(stats, t, 60, 50, settling(t));
    const s = stats.summary(t);
    expect(s.bpmRange).toEqual([145, 145]);
    expect(Math.round(s.periods[0].bpm * 10) / 10).toBe(145);
  });

  it('give no range until the tempo has settled', () => {
    const stats = new SessionStats(0);
    let t = run(stats, 0, SETTLE_SEC - 1, 50, dancing);
    expect(stats.summary(t).bpmRange).toBeNull();
    t = run(stats, t, 2, 50, dancing);
    expect(stats.summary(t).bpmRange).toEqual([120, 120]);
  });

  it('keep a record every few minutes, for slow trends', () => {
    const stats = new SessionStats(0);
    let t = run(stats, 0, PERIOD_SEC, 1000 / 60, { ...dancing, clipsMB: 300 });
    t = run(stats, t, PERIOD_SEC - 1, 1000 / 30, { ...dancing, clipsMB: 450, bpm: 140 }); // hot: 30 fps
    t = run(stats, t + 5, 10, 1000 / 30, quiet);
    const p = stats.summary(t).periods;
    expect(p).toHaveLength(3);
    expect(p.map((x) => Math.round(x.fps))).toEqual([60, 30, 30]);
    expect(p.map((x) => x.clipsMB)).toEqual([300, 450, 0]);
    expect(p.map((x) => Math.round(x.bpm))).toEqual([120, 140, 0]);
  });

  it('keep the last two hours of records', () => {
    const stats = new SessionStats(0);
    let t = 0;
    for (let i = 0; i < 30; i++) t = run(stats, t, PERIOD_SEC, 1000, { ...dancing, clipsMB: i });
    const p = stats.summary(t).periods;
    expect(p).toHaveLength(24);
    expect(p.at(-1)!.clipsMB).toBe(29);
  });
});

describe('the overlay', () => {
  it('shows durations as minutes or hours', () => {
    expect(duration(0)).toBe('0:00');
    expect(duration(125.7)).toBe('2:05');
    expect(duration(3723)).toBe('1:02:03');
  });

  it('puts the numbers in a few short lines', () => {
    const stats = new SessionStats(0);
    const t = run(stats, 0, 6, 1000 / 60, { ...dancing, heapMB: 80 });
    const lines = statsLines(stats.summary(t), 'demo, audio thread');
    expect(lines[0]).toBe('Session 0:06 · music 0:06 · demo, audio thread');
    expect(lines[1]).toBe('Tempo 120.0 · range 120.0–120.0 · beat lost 0×');
    expect(lines[2]).toBe('Frames 60 fps · dropped 0.0% · stalls 0');
    expect(lines[4]).toBe('Memory: clips 300 MB (2) · page 80 MB');
    expect(lines[5]).toBe(`Every ${PERIOD_SEC / 60} min: fps 60`);
  });
});
