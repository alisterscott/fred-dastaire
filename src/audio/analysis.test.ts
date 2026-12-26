import { describe, expect, it } from 'vitest';
import { BAND_EDGES, FFT_SIZE, FrameQueue, HOP, SoundAnalyser, type SoundFrame } from './analysis';
import { ByteSpectrum } from './spectrum';

const RATE = 48_000;

function sine(freq: number, amplitude: number, n: number, rate = RATE): Float32Array {
  return Float32Array.from({ length: n }, (_, i) => amplitude * Math.sin((2 * Math.PI * freq * i) / rate));
}

describe('ByteSpectrum (as AnalyserNode.getByteFrequencyData)', () => {
  const spectrum = new ByteSpectrum(FFT_SIZE);
  const binHz = RATE / FFT_SIZE;

  it('peaks at the bin of a tone', () => {
    const bins = spectrum.compute(sine(20 * binHz, 0.001, FFT_SIZE), 64); // quiet enough not to clamp at 255
    expect(bins.indexOf(Math.max(...bins))).toBe(20);
  });

  it('scales like the spec: |X|/N in dB, mapped from -100..-30 dB to 0..255', () => {
    // A tone exactly on a bin: Blackman-windowed peak = amplitude × 0.42 / 2.
    const level = (amplitude: number) => spectrum.compute(sine(20 * binHz, amplitude, FFT_SIZE), 32)[20];
    const expected = (amplitude: number) => Math.floor((255 / 70) * (20 * Math.log10(amplitude * 0.21) + 100));
    expect(level(0.01)).toBe(expected(0.01)); // -53.6 dB → 169
    expect(level(0.001)).toBe(expected(0.001)); // -73.6 dB → 96
    expect(level(1)).toBe(255); // above -30 dB: clamped
    expect([...spectrum.compute(new Float32Array(FFT_SIZE), 8)]).toEqual(Array(8).fill(0)); // silence
  });
});

describe('FrameQueue', () => {
  const frame = (time: number): SoundFrame => ({ time, onset: 0, accent: 0, level: 0, power: 0, bands: [] });

  it('hands over what arrived, oldest first, then is empty', () => {
    const q = new FrameQueue();
    q.add([frame(1), frame(2)]);
    q.add([frame(3)]);
    expect(q.take().map((f) => f.time)).toEqual([1, 2, 3]);
    expect(q.take()).toEqual([]);
  });

  it('keeps only the last 10 s while the page is hidden (no animation frames to take them)', () => {
    const q = new FrameQueue();
    // An hour in the background at ~62 analyses a second.
    for (let t = 0; t < 3600; t += 0.048) q.add([frame(t), frame(t + 0.016), frame(t + 0.032)]);
    expect(q.length).toBeLessThan(700);
    const kept = q.take();
    expect(kept[kept.length - 1].time - kept[0].time).toBeLessThanOrEqual(10);
  });
});

describe('SoundAnalyser', () => {
  it('analyses every HOP samples once it has a full window, timed at the middle of the window', () => {
    const analyser = new SoundAnalyser(RATE);
    const frames = [];
    // Delivered in 128-sample blocks, like the audio thread does.
    for (let start = 0; start < RATE; start += 128) frames.push(...analyser.push(new Float32Array(128), start));
    expect(frames.length).toBe(Math.floor((RATE - FFT_SIZE) / HOP) + 1);
    const first = frames[0].time * RATE;
    expect(first).toBeCloseTo(FFT_SIZE / 2, 5); // the window ends at sample FFT_SIZE
    expect((frames[1].time - frames[0].time) * RATE).toBeCloseTo(HOP, 5);
  });

  it('finds the clicks of a click track, at the right times', () => {
    const analyser = new SoundAnalyser(RATE);
    const sound = new Float32Array(RATE * 3);
    const clicks = [0.5, 1, 1.5, 2, 2.5];
    for (const t of clicks) for (let i = 0; i < 200; i++) sound[Math.round(t * RATE) + i] = 0.8 * Math.sin(i / 3) * Math.exp(-i / 60);
    const frames = [];
    for (let start = 0; start < sound.length; start += 128) frames.push(...analyser.push(sound.subarray(start, start + 128), start));
    // The window fades out at its edges, so a click counts most once it's near the middle:
    // the strongest onset around each click is within a hop of it (no lag).
    for (const t of clicks) {
      const near = frames.filter((f) => Math.abs(f.time - t) < 0.05);
      const strongest = near.reduce((a, b) => (b.onset > a.onset ? b : a));
      expect(strongest.onset).toBeGreaterThan(0.25);
      expect(Math.abs(strongest.time - t)).toBeLessThanOrEqual(HOP / RATE);
    }
    // Between clicks, nothing.
    expect(frames.filter((f) => clicks.every((t) => Math.abs(f.time - t) > 0.05)).every((f) => f.onset < 0.01)).toBe(true);
    expect(frames.every((f) => f.level >= 0 && f.level <= 255 && f.power >= 0)).toBe(true);
  });

  it("profiles the sound by band: a bass note and a high note show in their own bands", () => {
    const binHz = RATE / FFT_SIZE;
    const profile = (sound: Float32Array) => {
      const analyser = new SoundAnalyser(RATE);
      return analyser.push(sound, 0).at(-1)!.bands;
    };
    const silence = profile(new Float32Array(FFT_SIZE + HOP));
    expect(silence).toEqual(new Array(BAND_EDGES.length - 1).fill(0));
    const bass = profile(sine(2.5 * binHz, 0.01, FFT_SIZE + HOP)); // ~60 Hz
    const high = profile(sine(300 * binHz, 0.01, FFT_SIZE + HOP)); // ~7 kHz: above what the level and onsets look at
    const loudest = (bands: number[]) => bands.indexOf(Math.max(...bands));
    expect(loudest(bass)).toBe(0);
    expect(loudest(high)).toBe(BAND_EDGES.findIndex((e) => e > 300) - 1);
    expect(high[0]).toBe(0);
  });

  it('starts afresh after a reset', () => {
    const analyser = new SoundAnalyser(RATE);
    analyser.push(new Float32Array(FFT_SIZE + HOP), 0);
    analyser.reset();
    expect(analyser.push(new Float32Array(FFT_SIZE - 1), 10_000)).toEqual([]); // needs a full window again
  });
});
