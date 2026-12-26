import { describe, expect, it } from 'vitest';
import { TempoTracker, resample, detrend } from './tempo';
import { beatEnvelope, rng } from '../test/synth';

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

/** The tracker as it was before it held on to its tempo and checked twice the beat length. */
const BEFORE = { continuityOctaves: 0, challengeSec: 0, harmonicWeight: 0, preferenceOctaves: 1 };

/** Feed samples, estimating every 0.15 s as the page does: the tempo found at each time. */
function follow(tracker: TempoTracker, samples: { t: number; v: number }[]): { t: number; bpm: number }[] {
  const found: { t: number; bpm: number }[] = [];
  let last = -Infinity;
  for (const s of samples) {
    tracker.addSample(s.t, s.v);
    if (s.t - last < 0.15) continue;
    last = s.t;
    const est = tracker.estimate();
    if (est) found.push({ t: s.t, bpm: est.bpm });
  }
  return found;
}

describe('TempoTracker with an accent signal', () => {
  it('finds the tempo from the onsets, but puts the beats where the accents are', () => {
    // Loud off-beats (hi-hats between the kicks) in the onsets; only the kicks in the accents.
    const beat = (t: number, at: number) => (((t * 2 + at) % 1) < 0.05 ? 1 : 0);
    const plain = new TempoTracker();
    const accented = new TempoTracker();
    for (let i = 0; i < 600; i++) {
      const t = i / 60;
      const kick = beat(t, 0);
      const hat = beat(t, 0.5);
      plain.addSample(t, kick + 1.2 * hat);
      accented.addSample(t, kick + 1.2 * hat, kick);
    }
    const onKick = (e: { bpm: number; beatTime: number }) => phaseError(e.beatTime, 0, e.bpm) < 0.1;
    expect(plain.estimate()!.bpm).toBeCloseTo(120, 0);
    expect(onKick(plain.estimate()!)).toBe(false); // (on the hi-hats)
    expect(accented.estimate()!.bpm).toBeCloseTo(120, 0);
    expect(onKick(accented.estimate()!)).toBe(true);
  });
});

describe('TempoTracker over time', () => {
  it('hears a swung beat at its own tempo, not half of it', () => {
    // Kick on 1 and 3, a weaker snare on 2 and 4, and a swung off-beat two thirds of the way through each beat
    // (as in swing and shuffle). Every other beat repeats exactly, which once made the tracker answer half the tempo.
    const bpm = 150;
    const random = rng(3);
    const beat = 60 / bpm;
    const hit = (since: number, v: number) => (since >= 0 ? v * Math.exp(-since / 0.03) : 0);
    const samples = Array.from({ length: 600 }, (_, i) => {
      const t = i / 60;
      const n = Math.floor(t / beat);
      const into = t - n * beat;
      return { t, v: hit(into, n % 2 ? 0.6 : 1.5) + hit(into - (2 / 3) * beat, 0.6) + 0.05 * random() };
    });
    const heard = (o = {}) => {
      const tracker = new TempoTracker(o);
      for (const s of samples) tracker.addSample(s.t, s.v);
      return Math.round(tracker.estimate()!.bpm);
    };
    expect(heard(BEFORE)).toBe(75);
    expect(heard()).toBe(150);
  });

  it('holds on to its tempo through a short stretch of a different beat (a break), rather than flipping to it and back', () => {
    const music = [
      ...beatEnvelope({ bpm: 100, duration: 15 }),
      ...beatEnvelope({ bpm: 150, duration: 4, seed: 2 }).map((s) => ({ t: s.t + 15, v: s.v })),
      ...beatEnvelope({ bpm: 100, duration: 15, seed: 3 }).map((s) => ({ t: s.t + 19, v: s.v })),
    ];
    const flips = (o = {}) => {
      const found = follow(new TempoTracker(o), music).filter((f) => f.t > 6);
      return found.filter((f, i) => i > 0 && Math.abs(f.bpm / found[i - 1].bpm - 1) > 0.08).length;
    };
    expect(flips(BEFORE)).toBeGreaterThanOrEqual(2);
    expect(flips()).toBe(0);
  });

  it('follows a new song, once its tempo has kept winning for a few seconds', () => {
    const tracker = new TempoTracker();
    const before = follow(tracker, beatEnvelope({ bpm: 100, duration: 15 }));
    expect(before.at(-1)!.bpm).toBeCloseTo(100, 0);
    const after = follow(tracker, beatEnvelope({ bpm: 132, duration: 20 }).map((s) => ({ t: s.t + 15, v: s.v })));
    const changed = after.find((f) => Math.abs(f.bpm - 132) < 2)!;
    expect(changed).toBeDefined();
    expect(changed.t - 15).toBeLessThan(12); // (8 s window, then 3 s of the new tempo winning)
    for (const f of after.filter((x) => x.t > changed.t)) expect(Math.abs(f.bpm / 132 - 1)).toBeLessThan(0.02);
  });

  it('forgets the tempo it was holding on a reset (a new song after a pause)', () => {
    const tracker = new TempoTracker();
    follow(tracker, beatEnvelope({ bpm: 100, duration: 12 }));
    tracker.reset();
    const next = follow(tracker, beatEnvelope({ bpm: 132, duration: 6 }));
    expect(Math.abs(next[0].bpm / 132 - 1)).toBeLessThan(0.02); // straight away: nothing to hold on to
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
