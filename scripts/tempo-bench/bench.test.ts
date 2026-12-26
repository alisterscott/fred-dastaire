import { describe, expect, it } from 'vitest';
import { ROOMS, pinkNoise, placeInRoom, rms } from './rooms';
import { bassHits, follow, scoreTrack, spectraOf, type Reading } from './score';
import { TRACKS, trackUrl } from './tracks';

const RATE = 48000;
const db = (x: number) => 20 * Math.log10(x);

/** A click track: a low thump (like a kick drum) on every beat, and optionally a quieter, higher tick halfway between. */
function clicks(bpm: number, seconds: number, offbeats = 0): Float32Array {
  const out = new Float32Array(seconds * RATE);
  const beat = (60 / bpm) * RATE;
  for (let n = 0; n * beat < out.length; n++) {
    const at = Math.round(n * beat);
    for (let i = 0; i < 0.05 * RATE && at + i < out.length; i++) out[at + i] += Math.sin((2 * Math.PI * 60 * i) / RATE) * Math.exp(-i / (0.015 * RATE));
    const half = Math.round((n + 0.5) * beat);
    for (let i = 0; offbeats && i < 0.02 * RATE && half + i < out.length; i++) {
      out[half + i] += offbeats * Math.sin((2 * Math.PI * 3000 * i) / RATE) * Math.exp(-i / (0.004 * RATE));
    }
  }
  return out;
}

describe('the tempo bench', () => {
  it('lists 28 tracks with their tempos and where to download them', () => {
    expect(TRACKS).toHaveLength(28);
    expect(new Set(TRACKS.map((t) => t.name)).size).toBe(28);
    expect(trackUrl(TRACKS.find((t) => t.name === 'Hillbilly Swing')!)).toBe('https://incompetech.com/music/royalty-free/mp3-royaltyfree/Hillbilly%20Swing.mp3');
  });

  it('puts music in a room at its level, with its noise that far below', () => {
    const tone = Float32Array.from({ length: RATE }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / RATE));
    const clean = placeInRoom(tone, ROOMS.find((r) => r.name === 'clean')!);
    expect(db(rms(clean))).toBeCloseTo(-20, 1);
    const far = ROOMS.find((r) => r.name === 'far')!;
    const noiseOnly = placeInRoom(new Float32Array(RATE), { ...far, musicDb: -Infinity });
    expect(db(rms(noiseOnly))).toBeCloseTo(far.noiseDb, 1);
    expect(pinkNoise(10)).toEqual(pinkNoise(10)); // repeatable
  });

  it('follows a click track as the app does: on its tempo, steady, and on the beat', () => {
    const s = spectraOf(clicks(120, 30), RATE);
    expect(s.times[1] - s.times[0]).toBeCloseTo(768 / RATE, 6);
    const score = scoreTrack(follow(s), 120, bassHits(s));
    expect(score.related).toBe(1);
    expect(score.exact).toBe(1);
    expect(score.flips).toBe(0);
    expect(score.lockSec).toBeLessThan(5);
    expect(score.onBeat).toBeGreaterThan(0.5);
  });

  it('keeps the beat on the thumps when louder ticks fall between them', () => {
    const s = spectraOf(clicks(110, 30, 2), RATE);
    const followed = follow(s);
    const score = scoreTrack(followed, 110, bassHits(s));
    expect(score.related).toBeGreaterThan(0.9);
    // (The ticks' attack leaks into the bass bins a little, so the score is lower than for thumps alone; the same
    // dancing half a beat later scores the opposite way.)
    expect(score.onBeat).toBeGreaterThan(0.1);
    const late = followed.map((r) => ({ ...r, beat: r.beat + 0.5 }));
    expect(scoreTrack(late, 110, bassHits(s)).onBeat).toBeLessThan(-0.1);
  });
});

describe('scoring a track', () => {
  /** Readings every 0.1 s for 40 s: following `bpm(t)` with the beat at `phase` (0 on the beat, 0.5 between). */
  const readings = (bpm: (t: number) => number, phase = 0): Reading[] =>
    Array.from({ length: 400 }, (_, i) => {
      const time = i / 10;
      return { time, bpm: bpm(time), beat: (time * 2) % 1 === 0 ? phase : (time * 2 + phase) % 1 };
    });
  /** A bass hit on every beat at 120 BPM (every 0.5 s, i.e. every fifth reading). */
  const hits = Array.from({ length: 400 }, (_, i) => (i % 5 === 0 ? 1 : 0));

  it('counts the share of time on the tempo, or double or half it, from 10 s in until 8 s from the end', () => {
    const score = scoreTrack(readings((t) => (t < 20 ? 120 : 240)), 120, hits);
    expect(score.related).toBe(1);
    expect(score.exact).toBeCloseTo(0.45, 1); // 10-20 s of the 10-32 s counted
    expect(score.flips).toBe(1);
    expect(score.lockSec).toBe(0);
  });

  it('tells when the dancer never found it, and does not count a wrong tempo', () => {
    const score = scoreTrack(readings(() => 90), 120, hits);
    expect(score).toMatchObject({ related: 0, exact: 0, lockSec: null, onBeat: 0 });
  });

  it('scores the beat near 1 on the bass hits and near -1 between them', () => {
    expect(scoreTrack(readings(() => 120, 0), 120, hits).onBeat).toBeCloseTo(1, 5);
    expect(scoreTrack(readings(() => 120, 0.5), 120, hits).onBeat).toBeCloseTo(-1, 5);
  });
});
