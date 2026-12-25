import { describe, expect, it } from 'vitest';
import { AutoStyle, EnergyTracker, MIN_BARS, QUIET_ENTER, QUIET_EXIT, STYLES, meanSquare, powerDb } from './autoStyle';
import { clipBeatFor } from './choreo';

const FPS = 60;

/** Power for a level in dB. */
const power = (db: number) => 10 ** (db / 10);

/** Feed the tracker a constant loudness (dB) for some seconds. */
function hold(t: EnergyTracker, db: number, seconds: number) {
  for (let i = 0; i < seconds * FPS; i++) t.push(power(db), 1 / FPS);
}

describe('loudness helpers', () => {
  it('measures the power of a waveform in dB', () => {
    expect(meanSquare([0.5, -0.5, 0.5, -0.5])).toBe(0.25);
    expect(powerDb(meanSquare([0.1, -0.1]))).toBeCloseTo(-20, 5);
    expect(powerDb(0)).toBe(-120);
  });
});

describe('EnergyTracker', () => {
  it('reads steady music as not quiet', () => {
    const t = new EnergyTracker();
    hold(t, -20, 10);
    expect(t.quietness).toBeCloseTo(0, 5);
  });

  it('measures a quiet passage against the loud parts, within a few seconds', () => {
    const t = new EnergyTracker();
    hold(t, -20, 10);
    hold(t, -30, 1);
    expect(t.quietness).toBeLessThan(QUIET_ENTER); // a moment's dip isn't a quiet passage
    hold(t, -30, 5);
    expect(t.quietness).toBeGreaterThan(QUIET_ENTER);
    expect(t.quietness).toBeLessThanOrEqual(10);
  });

  it('comes back as soon as the music is loud again', () => {
    const t = new EnergyTracker();
    hold(t, -20, 10);
    hold(t, -30, 10);
    hold(t, -20, 3);
    expect(t.quietness).toBeLessThan(QUIET_EXIT);
  });

  it('slowly accepts a song that stays quiet as its new normal', () => {
    const t = new EnergyTracker();
    hold(t, -20, 10);
    hold(t, -28, 20);
    expect(t.quietness).toBeGreaterThan(QUIET_ENTER); // a 20 s breakdown still counts as quiet
    hold(t, -28, 180);
    expect(t.quietness).toBeLessThan(QUIET_EXIT);
  });

  it('is not fooled by starting on a drum hit', () => {
    const t = new EnergyTracker();
    // Spiky music: a loud frame every half second, near-silence between.
    for (let i = 0; i < 10 * FPS; i++) t.push(i % 30 < 3 ? power(-6) : power(-50), 1 / FPS);
    expect(t.quietness).toBeLessThan(QUIET_EXIT);
  });

  it('starts afresh after a reset', () => {
    const t = new EnergyTracker();
    hold(t, -10, 10);
    t.reset();
    hold(t, -40, 1);
    expect(t.quietness).toBeCloseTo(0, 5);
  });
});

/** Run the auto style from one beat to another at 60 fps and 120 BPM, with a quietness that may change by beat. */
function run(a: AutoStyle, from: number, to: number, quietness: (beat: number) => number, beats = 20) {
  const shown: { beat: number; clipBeat: number; mode: string }[] = [];
  for (let b = from; b < to; b += 2 / FPS) {
    a.update(b, beats, quietness(b));
    shown.push({ beat: b, clipBeat: clipBeatFor(a.clipBeat(b), beats, a.mode), mode: a.mode });
  }
  return shown;
}

describe('AutoStyle', () => {
  it('dances straight through while the music is loud', () => {
    const a = new AutoStyle();
    run(a, 0, 64, () => 0);
    expect(a.mode).toBe('pingpong');
    expect(a.switchedAt).toBeNull();
  });

  it('rocks in a quiet passage, changing only on a bar line', () => {
    const a = new AutoStyle();
    run(a, 0, 10, () => 0);
    run(a, 10, 30, () => QUIET_ENTER + 5); // quiet from beat 10 (mid-bar)
    expect(a.mode).toBe('rock');
    expect(a.switchedAt).toBe(12); // the next bar line
  });

  it('dances through again once the music is back', () => {
    const a = new AutoStyle();
    run(a, 0, 16, () => QUIET_ENTER + 5);
    run(a, 16, 41, () => 0);
    expect(a.mode).toBe('pingpong');
    expect(a.switchedAt! % 4).toBe(0);
  });

  it('holds its style when the music is in between quiet and loud', () => {
    const a = new AutoStyle();
    const between = (QUIET_ENTER + QUIET_EXIT) / 2;
    run(a, 0, 32, () => between);
    expect(a.mode).toBe('pingpong');
    run(a, 32, 48, () => QUIET_ENTER + 5);
    expect(a.mode).toBe('rock');
    run(a, 48, 80, () => between);
    expect(a.mode).toBe('rock');
  });

  it(`stays in a style for at least ${MIN_BARS} bars`, () => {
    const a = new AutoStyle();
    run(a, 0, 8, () => 0);
    run(a, 8, 9, () => QUIET_ENTER + 5);
    expect(a.switchedAt).toBe(8);
    // Loud again straight away: it waits out the minimum before going back.
    run(a, 9, 8 + 4 * MIN_BARS + 1, () => 0);
    expect(a.switchedAt).toBe(8 + 4 * MIN_BARS);
  });

  it('carries on from the frame on screen when it changes style, both ways', () => {
    const a = new AutoStyle();
    const quiet = (b: number) => (b >= 22 && b < 46 ? QUIET_ENTER + 5 : 0);
    const shown = run(a, 0, 64, quiet);
    const changes = shown.filter((s, i) => i > 0 && s.mode !== shown[i - 1].mode).map((s) => shown.indexOf(s));
    expect(changes.length).toBe(2);
    for (const i of changes) {
      // Between two frames the footage moves on by no more than it does in normal play.
      expect(Math.abs(shown[i].clipBeat - shown[i - 1].clipBeat)).toBeLessThan(0.1);
    }
  });

  it('starts a new clip from its first beat, keeping the style', () => {
    const a = new AutoStyle();
    run(a, 0, 30, () => QUIET_ENTER + 5);
    expect(a.offset).not.toBe(0);
    a.restart();
    expect(a.offset).toBe(0);
    expect(a.mode).toBe('rock');
    expect(clipBeatFor(a.clipBeat(0), 20, a.mode)).toBe(0);
  });

  it('is listed first among the styles', () => {
    expect(STYLES[0].id).toBe('auto');
    expect(STYLES.map((s) => s.id)).toEqual(['auto', 'loop', 'pingpong', 'rock']);
  });
});
