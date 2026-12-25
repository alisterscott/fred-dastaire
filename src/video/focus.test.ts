import { describe, expect, it } from 'vitest';
import { cropStart, fillGaps, focusTrack, liveliness, smooth } from './focus';

const W = 40;
const H = 20;

/** A grey frame with a bright figure 4 px wide at column `x` (or none), plus optional grain. */
function frame(x: number | null, grain = 0, seed = 1): Uint8Array {
  const f = new Uint8Array(W * H).fill(100);
  let s = seed;
  for (let i = 0; i < f.length; i++) {
    s = (s * 16807) % 2147483647;
    f[i] += Math.round(((s / 2147483647) * 2 - 1) * grain);
  }
  if (x !== null) for (let y = 4; y < H; y++) for (let dx = 0; dx < 4; dx++) f[y * W + x + dx] = 230;
  return f;
}

describe('focusTrack', () => {
  it('follows a figure moving across the frame', () => {
    const frames = Array.from({ length: 30 }, (_, i) => frame(2 + i));
    const track = focusTrack(frames, W, H, 24);
    expect(track[5]).toBeLessThan(track[15]);
    expect(track[15]).toBeLessThan(track[25]);
    // Where it is, within a couple of pixels (smoothing rounds the ends a little).
    expect(track[15] * W).toBeCloseTo(2 + 15 + 2, -0.5);
  });

  it("isn't fooled by film grain", () => {
    const frames = Array.from({ length: 30 }, (_, i) => frame(30, 12, i + 1)); // a figure standing still on the right
    frames[10] = frame(28, 12, 99); // ...who steps once
    const track = focusTrack(frames, W, H, 24);
    for (const x of track) expect(Math.abs(x * W - 30)).toBeLessThan(3);
  });

  it('ignores the camera panning (everything moving at once) and holds a pose it saw last', () => {
    const frames = Array.from({ length: 24 }, (_, i) => frame(i < 12 ? 8 + i : 19));
    // Frames 12-15: a pan, where the whole picture changes.
    for (let i = 12; i < 16; i++) frames[i] = frame(19).map((v, k) => (v + (k % 7) * 30 * (i % 2 ? 1 : -1)) & 255);
    const track = focusTrack(frames, W, H, 24);
    expect(track.every((x) => x > 0.15 && x < 0.65)).toBe(true);
  });

  it('puts a frame with no movement anywhere in the middle', () => {
    const still = Array.from({ length: 10 }, () => frame(null));
    expect([...focusTrack(still, W, H, 24)]).toEqual(Array(10).fill(0.5));
  });
});

describe('fillGaps', () => {
  it('draws a straight line across gaps and holds the ends', () => {
    expect([...fillGaps([null, 0.2, null, null, 0.8, null])].map((x) => +x.toFixed(2))).toEqual([0.2, 0.2, 0.4, 0.6, 0.8, 0.8]);
  });
});

describe('smooth', () => {
  it('smooths a jump without moving before or lagging after (symmetric)', () => {
    const step = Float32Array.from({ length: 40 }, (_, i) => (i < 20 ? 0 : 1));
    const s = smooth(step, 3);
    expect(s[19] + s[20]).toBeCloseTo(1, 1); // centred on the jump
    expect(s[0]).toBeCloseTo(0, 5);
    expect(s[39]).toBeCloseTo(1, 5);
  });
});

describe('cropStart', () => {
  const track = Float32Array.from([0.1, 0.5, 0.9]);

  it('centres the crop on the dancer at that time', () => {
    // 3 frames at 1 fps: frame 1 is shown at 1.5 s.
    expect(cropStart(track, 1.5, 1, 640, 200)).toBe(320 - 100);
    expect(cropStart(track, 1.0, 1, 640, 200)).toBeCloseTo((0.3 * 640) - 100); // between frames 0 and 1
  });

  it('keeps the crop inside the frame', () => {
    expect(cropStart(track, 0, 1, 640, 200)).toBe(0); // dancer near the left edge
    expect(cropStart(track, 3, 1, 640, 200)).toBe(440); // near the right edge
    expect(cropStart(track, 1.5, 1, 640, 640)).toBe(0); // a crop as wide as the frame
  });
});

describe('liveliness', () => {
  const still = Array.from({ length: 24 }, () => frame(20, 12)); // grain, but no one moving
  const strolling = Array.from({ length: 24 }, (_, i) => frame(5 + Math.floor(i / 2))); // a step every other frame
  const dashing = Array.from({ length: 24 }, (_, i) => frame(2 + i)); // a step every frame

  it('rates a clip by how much of the picture moves', () => {
    expect(liveliness(still, W, H, 24, 120)).toBe(0);
    const slow = liveliness(strolling, W, H, 24, 120);
    const fast = liveliness(dashing, W, H, 24, 120);
    expect(slow).toBeGreaterThan(0);
    expect(fast / slow).toBeGreaterThan(1.8); // (twice as many steps, give or take the ends)
    expect(fast / slow).toBeLessThan(2.2);
  });

  it('is per beat of the dance: the same steps to a slower tempo are livelier', () => {
    expect(liveliness(dashing, W, H, 24, 60)).toBeCloseTo(2 * liveliness(dashing, W, H, 24, 120));
  });

  it('leaves out the camera moving', () => {
    const panned = dashing.slice();
    for (let i = 10; i < 14; i++) panned[i] = frame(null).map((_, k) => (k * 37 + i * 101) % 256); // the whole picture changes
    expect(liveliness(panned, W, H, 24, 120)).toBeCloseTo(liveliness(dashing, W, H, 24, 120), 0);
  });
});
