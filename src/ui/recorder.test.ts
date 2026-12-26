import { describe, expect, it } from 'vitest';
import { MAX_SIZE, canRecord, clockTime, fitInside, pickFormat, recordingName, recordingSize } from './recorder';

describe('pickFormat', () => {
  it('records MP4 with H.264 and AAC where it can, as that plays everywhere', () => {
    expect(pickFormat(() => true)).toEqual({ mimeType: 'video/mp4;codecs=avc1,mp4a.40.2', extension: 'mp4' });
  });

  it('falls back to WebM (e.g. Firefox)', () => {
    const firefox = (t: string) => t.startsWith('video/webm');
    expect(pickFormat(firefox)).toEqual({ mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm' });
  });

  it("takes plain MP4 where the codecs can't be named (e.g. Safari)", () => {
    expect(pickFormat((t) => t === 'video/mp4')?.mimeType).toBe('video/mp4');
  });

  it('gives up where nothing can be recorded', () => {
    expect(pickFormat(() => false)).toBeNull();
  });
});

describe('recordingSize', () => {
  it('scales a 4:3 picture up to 720 lines', () => {
    expect(recordingSize(480, 360)).toEqual({ width: 960, height: 720 });
  });

  it('keeps a wide picture within 1280 across', () => {
    expect(recordingSize(1440, 360)).toEqual({ width: 1280, height: 320 });
  });

  it('scales a big picture down', () => {
    expect(recordingSize(2560, 1440)).toEqual({ width: 1280, height: 720 });
  });

  it('always gives even numbers of pixels, as H.264 needs', () => {
    for (const [w, h] of [[481, 359], [640, 349], [333, 777], [1, 1]]) {
      const size = recordingSize(w, h);
      expect(size.width % 2, `${w}×${h}`).toBe(0);
      expect(size.height % 2, `${w}×${h}`).toBe(0);
      expect(size.width).toBeLessThanOrEqual(MAX_SIZE.width + 1);
      expect(size.height).toBeLessThanOrEqual(MAX_SIZE.height + 1);
    }
  });
});

describe('fitInside', () => {
  it('fills a frame of the same shape', () => {
    expect(fitInside(480, 360, 960, 720)).toEqual({ x: 0, y: 0, width: 960, height: 720 });
  });

  it('puts a wider picture in the middle, with bars above and below', () => {
    expect(fitInside(640, 270, 960, 720)).toEqual({ x: 0, y: 157.5, width: 960, height: 405 });
  });

  it('puts a narrower picture in the middle, with bars at the sides', () => {
    expect(fitInside(360, 360, 960, 720)).toEqual({ x: 120, y: 0, width: 720, height: 720 });
  });
});

describe('recordingName', () => {
  it('names the file after when the recording started', () => {
    expect(recordingName(new Date(2026, 11, 26, 14, 5), 'mp4')).toBe('fred-dastaire-2026-12-26-1405.mp4');
    expect(recordingName(new Date(2027, 0, 3, 9, 30), 'webm')).toBe('fred-dastaire-2027-01-03-0930.webm');
  });
});

describe('clockTime', () => {
  it('shows minutes and seconds', () => {
    expect(clockTime(0)).toBe('0:00');
    expect(clockTime(7.9)).toBe('0:07');
    expect(clockTime(90)).toBe('1:30');
    expect(clockTime(600)).toBe('10:00');
  });
});

describe('canRecord', () => {
  it('is never offered on a phone or tablet', () => {
    expect(canRecord(true)).toBe(false);
  });

  it('is not offered where the browser has no MediaRecorder (as here, in Node)', () => {
    expect(canRecord(false)).toBe(false);
  });
});
