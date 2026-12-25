import { describe, expect, it } from 'vitest';
import { TempoTracker, resample, detrend } from './tempo';
import { beatEnvelope } from '../test/synth';

function track(samples: { t: number; v: number }[], opts = {}) {
  const tracker = new TempoTracker(opts);
  for (const s of samples) tracker.addSample(s.t, s.v);
  return tracker.estimate();
}

/** Distance (in beats) between two phases, wrapped to [0, 0.5]. */
function phaseError(beatTime: number, offset: number, bpm: number) {
  const beats = ((beatTime - offset) * bpm) / 60;
  return Math.abs(beats - Math.round(beats));
}

describe('TempoTracker', () => {
  it.each([72, 90, 100, 120, 128, 140, 160])('finds %i BPM', (bpm) => {
    const est = track(beatEnvelope({ bpm, duration: 10, offset: 0.137 }));
    expect(est).not.toBeNull();
    expect(est!.bpm).toBeGreaterThan(bpm * 0.98);
    expect(est!.bpm).toBeLessThan(bpm * 1.02);
  });

  it('may track very fast tempos at half-time (fine for dancing)', () => {
    const est = track(beatEnvelope({ bpm: 174, duration: 10 }))!;
    const ratio = est.bpm / 174;
    expect([0.5, 1].some((r) => Math.abs(ratio - r) < 0.02)).toBe(true);
  });

  it('finds where the beats fall', () => {
    const bpm = 120;
    const offset = 0.21;
    const est = track(beatEnvelope({ bpm, duration: 10, offset }))!;
    expect(phaseError(est.beatTime, offset, bpm)).toBeLessThan(0.05);
  });

  it('copes with noise and off-beat hits', () => {
    const bpm = 110;
    const offset = 0.05;
    const est = track(beatEnvelope({ bpm, duration: 10, offset, noise: 0.3, offbeat: 0.5, seed: 7 }))!;
    expect(est.bpm).toBeGreaterThan(bpm * 0.98);
    expect(est.bpm).toBeLessThan(bpm * 1.02);
    expect(phaseError(est.beatTime, offset, bpm)).toBeLessThan(0.08);
  });

  it('needs a few seconds of audio before answering', () => {
    expect(track(beatEnvelope({ bpm: 120, duration: 1.5 }))).toBeNull();
  });

  it('returns null for silence', () => {
    const silent = Array.from({ length: 600 }, (_, i) => ({ t: i / 60, v: 0 }));
    expect(track(silent)).toBeNull();
  });

  it('gives low confidence for random noise and high for a clear beat', () => {
    const noise = track(beatEnvelope({ bpm: 120, duration: 10, noise: 1, seed: 3 }).map((s) => ({ t: s.t, v: s.v * 0 + Math.random() })));
    const clear = track(beatEnvelope({ bpm: 120, duration: 10 }))!;
    expect(clear.confidence).toBeGreaterThan(0.3);
    if (noise) expect(noise.confidence).toBeLessThan(clear.confidence);
  });

  it('only keeps the analysis window of history', () => {
    const tracker = new TempoTracker({ windowSec: 4 });
    for (const s of beatEnvelope({ bpm: 120, duration: 20 })) tracker.addSample(s.t, s.v);
    expect(tracker.historySec).toBeLessThanOrEqual(5.1);
  });

  it('follows a tempo change once the window has moved on', () => {
    const tracker = new TempoTracker();
    for (const s of beatEnvelope({ bpm: 100, duration: 10 })) tracker.addSample(s.t, s.v);
    for (const s of beatEnvelope({ bpm: 130, duration: 10 })) tracker.addSample(s.t + 10, s.v);
    expect(tracker.estimate()!.bpm).toBeCloseTo(130, 0);
  });
});

describe('resample', () => {
  it('linearly interpolates onto a uniform grid', () => {
    const out = resample([0, 1], [0, 10], 0, 1, 4);
    expect(Array.from(out)).toEqual([0, 2.5, 5, 7.5, 10]);
  });
});

describe('detrend', () => {
  it('removes a constant level', () => {
    const out = detrend(new Float64Array(50).fill(3));
    expect(Math.max(...out)).toBeCloseTo(0);
  });
});
