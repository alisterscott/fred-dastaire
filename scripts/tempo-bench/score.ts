/**
 * Follows music the way the app does (onsets → tempo tracker → beat clock) and
 * scores how well the dancer would keep time: on the right tempo, steady, and on
 * the beat rather than between.
 */
import { ESTIMATE_INTERVAL, FFT_SIZE, HOP, LEVEL_BINS, LEVEL_DECAY, SILENCE_LEVEL, bandLevel, heldLevel } from '../../src/audio/analysis';
import { BeatSignals } from '../../src/audio/onset';
import { ByteSpectrum } from '../../src/audio/spectrum';
import { BeatClock, type BeatClockOptions } from '../../src/sync/beatClock';
import { TempoTracker, type TempoOptions } from '../../src/sync/tempo';

/** The analyser's spectra of some audio: LEVEL_BINS bytes a frame, as the onset detectors see them. */
export interface Spectra {
  times: Float64Array;
  spectra: Uint8Array;
}

/** Spectra every HOP samples, timed at the middle of each window, as the analyser on the audio thread computes them. */
export function spectraOf(samples: Float32Array, sampleRate: number): Spectra {
  const fft = new ByteSpectrum(FFT_SIZE);
  const count = Math.max(0, Math.floor((samples.length - FFT_SIZE) / HOP) + 1);
  const times = new Float64Array(count);
  const spectra = new Uint8Array(count * LEVEL_BINS);
  for (let f = 0; f < count; f++) {
    const end = FFT_SIZE + f * HOP;
    fft.compute(samples.subarray(end - FFT_SIZE, end), LEVEL_BINS, spectra.subarray(f * LEVEL_BINS, (f + 1) * LEVEL_BINS));
    times[f] = (end - FFT_SIZE / 2) / sampleRate;
  }
  return { times, spectra };
}

const frame = (s: Spectra, f: number) => s.spectra.subarray(f * LEVEL_BINS, (f + 1) * LEVEL_BINS);

/** What the dancer is doing at each frame: the tempo followed (0 if not following one) and the beat clock's position. */
export interface Reading {
  time: number;
  bpm: number;
  beat: number;
}

export interface FollowOptions {
  tempo?: Partial<TempoOptions>;
  clock?: Partial<BeatClockOptions>;
}

/** Follow the music frame by frame, as the audio engine and page do. */
export function follow(s: Spectra, opts: FollowOptions = {}): Reading[] {
  const signals = new BeatSignals();
  const tempo = new TempoTracker(opts.tempo);
  const clock = new BeatClock(opts.clock);
  const out: Reading[] = [];
  let level = 0;
  let lastTime: number | null = null;
  let lastEstimate = -Infinity;
  for (let f = 0; f < s.times.length; f++) {
    const time = s.times[f];
    const spectrum = frame(s, f);
    level = heldLevel(level, bandLevel(spectrum, LEVEL_BINS), lastTime === null ? 0 : time - lastTime, LEVEL_DECAY);
    lastTime = time;
    const { onset, accent } = signals.push(spectrum);
    tempo.addSample(time, onset, accent);
    if (time - lastEstimate >= ESTIMATE_INTERVAL) {
      lastEstimate = time;
      clock.update(level < SILENCE_LEVEL ? null : tempo.estimate(), time);
    }
    clock.advance(time);
    // Following, as the page judges it.
    const live = clock.bpm > 0 && clock.drive > 0.5;
    out.push({ time, bpm: live ? clock.bpm : 0, beat: clock.positionAt(time) });
  }
  return out;
}

/**
 * The real beats, to check the dancer is on them: bass hits (kick drum, walking bass) in the clean audio, frame by
 * frame. Most music puts its bass on the beat; hi-hats and off-beat chords, which can fool a tracker, fall between.
 */
export function bassHits(clean: Spectra): Float32Array {
  const hits = new Float32Array(clean.times.length);
  for (let f = 1; f < hits.length; f++) {
    const now = frame(clean, f);
    const before = frame(clean, f - 1);
    for (let k = 0; k < 6; k++) hits[f] += Math.max(0, now[k] - before[k]);
  }
  return hits;
}

export interface TrackScore {
  /** Share of the time on the listed tempo, or double or half it (either looks right when dancing). */
  related: number;
  /** Share of the time on the listed tempo itself. */
  exact: number;
  /** Jumps of more than 8% in the tempo followed. */
  flips: number;
  /** When it first followed a related tempo (s), or null if it never did. */
  lockSec: number | null;
  /**
   * How well the dancer's beats line up with the bass hits while on the listed tempo: 1 exactly on them,
   * -1 exactly between them (on the off-beats), ~0 for no relation.
   */
  onBeat: number;
}

const near = (a: number, b: number) => Math.abs(a / b - 1) < 0.04;

/**
 * Score what the dancer did against the track's listed tempo. The first `skipStart` and last `skipEnd` seconds don't
 * count towards the shares (finding the beat at the start, and a fade-out), but do count for when it locked on.
 */
export function scoreTrack(readings: Reading[], listedBpm: number, hits: ArrayLike<number>, skipStart = 10, skipEnd = 8): TrackScore {
  const end = readings.length ? readings[readings.length - 1].time : 0;
  let counted = 0;
  let related = 0;
  let exact = 0;
  let flips = 0;
  let previous = 0;
  let lockSec: number | null = null;
  let alignment = 0;
  let bass = 0;
  readings.forEach((r, i) => {
    if (r.bpm && previous && Math.abs(r.bpm / previous - 1) > 0.08) flips++;
    if (r.bpm) previous = r.bpm;
    const isRelated = r.bpm > 0 && [1, 2, 0.5].some((k) => near(r.bpm, listedBpm * k));
    if (isRelated && lockSec === null) lockSec = r.time;
    if (r.time < skipStart || r.time > end - skipEnd) return;
    counted++;
    if (isRelated) related++;
    if (r.bpm > 0 && near(r.bpm, listedBpm)) {
      exact++;
      alignment += hits[i] * Math.cos(2 * Math.PI * r.beat);
      bass += hits[i];
    }
  });
  return {
    related: counted ? related / counted : 0,
    exact: counted ? exact / counted : 0,
    flips,
    lockSec,
    onBeat: bass ? alignment / bass : 0,
  };
}
