/**
 * Tempo + beat-phase estimation from an onset-strength envelope.
 *
 * Feed it (time, strength) samples at any irregular rate (e.g. once per animation
 * frame). It resamples the last few seconds onto a uniform grid, finds the beat
 * period by autocorrelation, then finds where the beats fall with a comb filter
 * (on a second, accent signal if given).
 *
 * Choosing the period is where trackers go wrong on real music: a swing beat
 * splits into three, so 2/3 or 4/3 of the tempo is periodic too, and double and
 * half time always are. So each candidate period is scored on:
 * - how periodic the sound is at that period, and at twice it (two beats are
 *   half a bar in 4/4; two of a 2/3-tempo candidate's beats are three real ones);
 * - a preference for tempos near 120 BPM (double/half-time mistakes);
 * - a preference for the tempo it found last time, so near-ties don't flip it
 *   back and forth. A different tempo that keeps winning on its own merits for
 *   a few seconds (a new song, or a wrong first guess) still takes over.
 * Tuned on 28 tracks of swing, funk, dub, ska, electronic, rock and metal from
 * 75 to 178 BPM (npm run tempo-score): on a tempo that looks right 97% and 72%
 * of the time (was 90% and 65%), flipping 111 times in all instead of 939.
 *
 * Pure logic with no Web Audio dependency, so it is unit tested directly.
 */

export interface TempoOptions {
  /** Seconds of history analysed. */
  windowSec: number;
  /** Uniform grid rate (Hz) the envelope is resampled to. */
  gridHz: number;
  minBpm: number;
  maxBpm: number;
  /** Centre of the tempo preference curve. */
  preferredBpm: number;
  /** Width of the preference curve, in octaves. */
  preferenceOctaves: number;
  /** Width (octaves) of the preference for the tempo found last time (0: none). */
  continuityOctaves: number;
  /** How much a tempo far from last time's still counts (0..1). */
  continuityFloor: number;
  /** Weight of the periodicity at twice a candidate's period (its bar structure), when choosing between tempos. */
  harmonicWeight: number;
  /** Seconds a different tempo must win on its own merits, without a break, before it replaces the one held (0: at once). */
  challengeSec: number;
}

export interface TempoEstimate {
  bpm: number;
  /** Time (same clock as the samples) of a recent beat. */
  beatTime: number;
  /** 0..1, how strongly periodic the envelope is. */
  confidence: number;
}

export const DEFAULT_TEMPO_OPTIONS: TempoOptions = {
  windowSec: 8,
  gridHz: 100,
  minBpm: 60,
  maxBpm: 190,
  preferredBpm: 120,
  preferenceOctaves: 0.8,
  continuityOctaves: 0.1,
  continuityFloor: 0.7,
  harmonicWeight: 1,
  challengeSec: 3,
};

export class TempoTracker {
  readonly opts: TempoOptions;
  private times: number[] = [];
  private values: number[] = [];
  private accents: number[] = [];
  /** The period (grid samples) found last time, or null. */
  private lastPeriod: number | null = null;
  /** A different tempo winning on its own merits: its lag, and since when (sample time). */
  private challenger: { lag: number; since: number } | null = null;

  constructor(opts: Partial<TempoOptions> = {}) {
    this.opts = { ...DEFAULT_TEMPO_OPTIONS, ...opts };
  }

  /**
   * One onset sample: `strength` for finding the tempo, and `accent` (if different) for where the beats fall.
   * (See BeatSignals: the tempo is heard best in whole bands, the beats' places on the kick drum.)
   */
  addSample(time: number, strength: number, accent = strength): void {
    const last = this.times[this.times.length - 1];
    if (last !== undefined && time <= last) return; // ignore out-of-order samples
    this.times.push(time);
    this.values.push(strength);
    this.accents.push(accent);
    // Drop history older than the window (plus a little slack for interpolation).
    const cutoff = time - this.opts.windowSec - 1;
    let drop = 0;
    while (drop < this.times.length && this.times[drop] < cutoff) drop++;
    if (drop > 0) {
      this.times.splice(0, drop);
      this.values.splice(0, drop);
      this.accents.splice(0, drop);
    }
  }

  reset(): void {
    this.times = [];
    this.values = [];
    this.accents = [];
    this.lastPeriod = null;
    this.challenger = null;
  }

  /** Seconds of history currently held. */
  get historySec(): number {
    if (this.times.length < 2) return 0;
    return this.times[this.times.length - 1] - this.times[0];
  }

  estimate(): TempoEstimate | null {
    const { gridHz, minBpm, maxBpm, windowSec } = this.opts;
    const span = Math.min(this.historySec, windowSec);
    // Need a few beats' worth of signal at the slowest tempo.
    if (span < Math.max(3, (3 * 60) / minBpm)) return null;

    const end = this.times[this.times.length - 1];
    const start = end - span;
    const env = detrend(resample(this.times, this.values, start, end, gridHz));
    const n = env.length;

    let energy = 0;
    for (let i = 0; i < n; i++) energy += env[i] * env[i];
    if (energy < 1e-9) return null;

    // Autocorrelation over the allowed lag range.
    const minLag = Math.floor((60 * gridHz) / maxBpm);
    const maxLag = Math.min(Math.ceil((60 * gridHz) / minBpm), Math.floor(n / 2));
    const harmonics = this.opts.harmonicWeight > 0;
    const lastLag = harmonics ? Math.min(2 * maxLag + 1, n - 1) : maxLag + 1;
    const ac = new Float64Array(lastLag + 1);
    for (let lag = minLag - 1; lag <= lastLag; lag++) {
      let sum = 0;
      for (let i = 0; i + lag < n; i++) sum += env[i] * env[i + lag];
      // Normalise by overlap so long lags aren't penalised.
      ac[lag] = sum / (n - lag);
    }

    const prefLag = (60 * gridHz) / this.opts.preferredBpm;
    let bestLag = -1;
    let bestScore = -Infinity;
    let freeLag = -1;
    let freeScore = -Infinity;
    /** Periodicity at (about) lag l, for the check at twice a candidate's period. */
    const near = (l: number) => (harmonics && l + 1 <= lastLag ? Math.max(ac[l - 1], ac[l], ac[l + 1]) : 0);
    const { continuityOctaves: width, continuityFloor: floor } = this.opts;
    for (let lag = minLag; lag <= maxLag; lag++) {
      // Only consider local peaks.
      if (!(ac[lag] >= ac[lag - 1] && ac[lag] >= ac[lag + 1])) continue;
      const octaves = Math.log2(lag / prefLag) / this.opts.preferenceOctaves;
      let score = (ac[lag] + this.opts.harmonicWeight * near(2 * lag)) * Math.exp(-0.5 * octaves * octaves);
      if (score > freeScore) {
        freeScore = score;
        freeLag = lag;
      }
      if (width > 0 && this.lastPeriod !== null) {
        const away = Math.log2(lag / this.lastPeriod) / width;
        score *= floor + (1 - floor) * Math.exp(-0.5 * away * away);
      }
      if (score > bestScore) {
        bestScore = score;
        bestLag = lag;
      }
    }
    if (bestLag < 0) return null;
    // A different tempo that keeps winning on its own merits (a new song, or a wrong first guess) takes over.
    const same = (a: number, b: number) => Math.abs(a / b - 1) < 0.04;
    // (Double or half time counts as the same challenger: a new song's winner often alternates between them.)
    const related = (a: number, b: number) => same(a, b) || same(a, 2 * b) || same(2 * a, b);
    if (same(freeLag, bestLag)) this.challenger = null;
    else if (!this.challenger || !related(this.challenger.lag, freeLag)) this.challenger = { lag: freeLag, since: end };
    else if (end - this.challenger.since >= this.opts.challengeSec) {
      bestLag = freeLag;
      this.challenger = null;
    }

    const period = refinePeriod(env, bestLag, ac);
    this.lastPeriod = period;
    const bpm = (60 * gridHz) / period;

    const zeroLag = energy / n;
    const confidence = clamp(ac[bestLag] / zeroLag, 0, 1);

    const beatIndex = findBeatPhase(detrend(resample(this.times, this.accents, start, end, gridHz)), period);
    return { bpm, beatTime: start + beatIndex / gridHz, confidence };
  }
}

/** Linear-interpolate irregular samples onto a uniform grid covering [start, end]. */
export function resample(
  times: number[],
  values: number[],
  start: number,
  end: number,
  hz: number,
): Float64Array {
  const n = Math.max(1, Math.floor((end - start) * hz) + 1);
  const out = new Float64Array(n);
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = start + i / hz;
    while (j < times.length - 2 && times[j + 1] < t) j++;
    const t0 = times[j];
    const t1 = times[j + 1] ?? t0;
    const v0 = values[j];
    const v1 = values[j + 1] ?? v0;
    const f = t1 > t0 ? clamp((t - t0) / (t1 - t0), 0, 1) : 0;
    out[i] = v0 + (v1 - v0) * f;
  }
  return out;
}

/** Subtract a ~0.25 s moving average and half-wave rectify, leaving onset peaks. */
export function detrend(env: Float64Array, radius = 12): Float64Array {
  const n = env.length;
  const out = new Float64Array(n);
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + env[i];
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - radius);
    const hi = Math.min(n, i + radius + 1);
    const mean = (prefix[hi] - prefix[lo]) / (hi - lo);
    out[i] = Math.max(0, env[i] - mean);
  }
  return out;
}

/**
 * Integer autocorrelation lags quantise tempo coarsely (lag 50 vs 49 at 100 Hz is
 * 120 vs 122.4 BPM). Use multiples of the lag (where they fit) plus parabolic
 * interpolation to get a fractional period.
 */
function refinePeriod(env: Float64Array, lag: number, ac: Float64Array): number {
  const parabolic = (a: number, b: number, c: number) => {
    const d = a - 2 * b + c;
    return d === 0 ? 0 : clamp((0.5 * (a - c)) / d, -0.5, 0.5);
  };
  let period = lag + parabolic(ac[lag - 1], ac[lag], ac[lag + 1]);

  // Look for the peak near k*lag for the largest k that still fits in the window.
  const n = env.length;
  const k = Math.floor((n * 0.6) / lag);
  if (k >= 2) {
    const centre = Math.round(period * k);
    let best = centre;
    let bestVal = -Infinity;
    const vals = new Map<number, number>();
    const acAt = (l: number) => {
      if (!vals.has(l)) {
        let s = 0;
        for (let i = 0; i + l < n; i++) s += env[i] * env[i + l];
        vals.set(l, s / (n - l));
      }
      return vals.get(l)!;
    };
    for (let l = centre - k; l <= centre + k; l++) {
      if (l + 1 >= n) continue;
      const v = acAt(l);
      if (v > bestVal) {
        bestVal = v;
        best = l;
      }
    }
    if (best + 1 < n) {
      const refined = (best + parabolic(acAt(best - 1), acAt(best), acAt(best + 1))) / k;
      // Only accept if it agrees with the coarse estimate.
      if (Math.abs(refined - period) < 1) period = refined;
    }
  }
  return period;
}

/**
 * Comb filter: for each candidate offset within one period, sum the envelope at
 * offset + k*period counting back from the newest sample, with recent beats
 * weighted more heavily. Returns the grid index of the most recent beat.
 */
export function findBeatPhase(env: Float64Array, period: number): number {
  const n = env.length;
  const steps = Math.max(1, Math.round(period));
  let bestOffset = 0;
  let bestScore = -Infinity;
  for (let off = 0; off < steps; off++) {
    let score = 0;
    let weight = 1;
    for (let pos = n - 1 - off; pos >= 0; pos -= period) {
      // Small neighbourhood max tolerates jitter in onset timing.
      const i = Math.round(pos);
      const v = Math.max(env[i] ?? 0, env[i - 1] ?? 0, env[i + 1] ?? 0);
      score += v * weight;
      weight *= 0.9;
    }
    if (score > bestScore) {
      bestScore = score;
      bestOffset = off;
    }
  }
  return n - 1 - bestOffset;
}

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}
