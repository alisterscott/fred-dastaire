/** Test helpers: synthetic onset envelopes with a known tempo and phase. */

/** Deterministic PRNG so tests are repeatable. */
export function rng(seed = 1): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

export interface EnvelopeOpts {
  bpm: number;
  /** Time of the first beat. */
  offset?: number;
  duration: number;
  /** Mean sample rate; samples are jittered like requestAnimationFrame. */
  hz?: number;
  noise?: number;
  /** Add off-beat (eighth note) hits at this relative strength. */
  offbeat?: number;
  seed?: number;
}

export function beatEnvelope(o: EnvelopeOpts): { t: number; v: number }[] {
  const { bpm, offset = 0, duration, hz = 60, noise = 0.05, offbeat = 0, seed = 1 } = o;
  const rand = rng(seed);
  const period = 60 / bpm;
  const out: { t: number; v: number }[] = [];
  let t = 0;
  while (t < duration) {
    const sinceBeat = (((t - offset) % period) + period) % period;
    const sinceHalf = (((t - offset - period / 2) % period) + period) % period;
    let v = Math.exp(-sinceBeat / 0.03) + offbeat * Math.exp(-sinceHalf / 0.03);
    v += noise * rand();
    out.push({ t, v });
    t += (1 / hz) * (0.8 + 0.4 * rand());
  }
  return out;
}
