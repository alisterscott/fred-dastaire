/**
 * Tempo + beat-phase estimation from an onset-strength envelope.
 *
 * Feed it (time, strength) samples at any irregular rate (e.g. once per animation
 * frame). It resamples the last few seconds onto a uniform grid, finds the beat
 * period by autocorrelation (weighted towards ~120 BPM to avoid half/double-tempo
 * mistakes), then finds where the beats fall with a comb filter.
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
  preferenceOctaves: 1,
};

export class TempoTracker {
  readonly opts: TempoOptions;
  private times: number[] = [];
  private values: number[] = [];

  constructor(opts: Partial<TempoOptions> = {}) {
    this.opts = { ...DEFAULT_TEMPO_OPTIONS, ...opts };
  }

  addSample(time: number, strength: number): void {
    const last = this.times[this.times.length - 1];
    if (last !== undefined && time <= last) return; // ignore out-of-order samples
    this.times.push(time);
    this.values.push(strength);
    // Drop history older than the window (plus a little slack for interpolation).
    const cutoff = time - this.opts.windowSec - 1;
    let drop = 0;
    while (drop < this.times.length && this.times[drop] < cutoff) drop++;
    if (drop > 0) {
      this.times.splice(0, drop);
      this.values.splice(0, drop);
    }
  }

  reset(): void {
    this.times = [];
    this.values = [];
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
    const ac = new Float64Array(maxLag + 2);
    for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
      let sum = 0;
      for (let i = 0; i + lag < n; i++) sum += env[i] * env[i + lag];
      // Normalise by overlap so long lags aren't penalised.
      ac[lag] = sum / (n - lag);
    }

    const prefLag = (60 * gridHz) / this.opts.preferredBpm;
    let bestLag = -1;
    let bestScore = -Infinity;
    for (let lag = minLag; lag <= maxLag; lag++) {
      // Only consider local peaks.
      if (!(ac[lag] >= ac[lag - 1] && ac[lag] >= ac[lag + 1])) continue;
      const octaves = Math.log2(lag / prefLag) / this.opts.preferenceOctaves;
      const score = ac[lag] * Math.exp(-0.5 * octaves * octaves);
      if (score > bestScore) {
        bestScore = score;
        bestLag = lag;
      }
    }
    if (bestLag < 0) return null;

    const period = refinePeriod(env, bestLag, ac);
    const bpm = (60 * gridHz) / period;

    const zeroLag = energy / n;
    const confidence = clamp(ac[bestLag] / zeroLag, 0, 1);

    const beatIndex = findBeatPhase(env, period);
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
