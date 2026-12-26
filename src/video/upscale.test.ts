import { describe, expect, it } from 'vitest';
import { upscaledSize } from './upscale';

describe('upscaledSize', () => {
  it('draws an upright phone screen at twice its CSS pixels, though the phone has three', () => {
    // One dancer in full screen on a phone held upright: a slice of a 640 × 476 frame the shape of a 390 × 844 screen.
    const slice = Math.round(476 * (390 / 844)); // (as chorusLayout cuts it)
    const size = upscaledSize(slice, 476, 390, 844, 3)!;
    expect(size.height).toBeCloseTo(2 * 844, -1);
    expect(size.width).toBeCloseTo(2 * 390, -1);
  });

  it('fits the picture inside the box, as the page shows it', () => {
    // A 4:3 frame on a wide screen: as tall as the screen, with bars at the sides.
    expect(upscaledSize(640, 480, 1920, 1080, 1)).toEqual({ width: 1440, height: 1080 });
  });

  it('leaves small enlargements to the browser', () => {
    expect(upscaledSize(640, 480, 700, 525, 1)).toBeNull(); // 1.1×
    expect(upscaledSize(640, 480, 700, 525, 2)).toEqual({ width: 1400, height: 1050 }); // 2.2× on a high-density screen
  });

  it('gives nothing for an empty picture', () => {
    expect(upscaledSize(0, 0, 390, 844, 3)).toBeNull();
  });
});
