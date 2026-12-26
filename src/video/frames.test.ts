import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeWidth, downloadVideo, frameBytes, framesAt, waitForEvent, type FrameSet } from './frames';

describe('framesAt', () => {
  it('picks the frame whose time slot contains the time', () => {
    expect(framesAt(0.5 / 24, 24, 100)).toEqual({ a: 0, b: 1, mix: 0 });
    expect(framesAt(10.5 / 24, 24, 100).a).toBe(10);
  });

  it('blends halfway between frames', () => {
    expect(framesAt(11 / 24, 24, 100).mix).toBeCloseTo(0.5);
  });

  it('clamps to the ends', () => {
    expect(framesAt(-1, 24, 100)).toEqual({ a: 0, b: 1, mix: 0 });
    expect(framesAt(99, 24, 100)).toEqual({ a: 99, b: 99, mix: 0 });
  });
});

describe('decodeWidth', () => {
  it('decodes the full 640 px for "Fill the screen", whose big panels show the most detail', () => {
    expect(decodeWidth({ deviceMemory: 8, fillTheScreen: true })).toBe(640);
    expect(decodeWidth({ deviceMemory: 8, fillTheScreen: false })).toBe(480);
  });

  it('decodes the full 640 px in full screen, where each film pixel is shown several screen pixels across', () => {
    expect(decodeWidth({ deviceMemory: 8, fillTheScreen: false, fullScreen: true })).toBe(640);
    expect(decodeWidth({ fillTheScreen: false, fullScreen: true })).toBe(640);
    expect(decodeWidth({ deviceMemory: 4, fillTheScreen: false, fullScreen: true })).toBe(360);
  });

  it("assumes enough memory where the browser doesn't say (Safari, Firefox)", () => {
    expect(decodeWidth({ fillTheScreen: true })).toBe(640);
    expect(decodeWidth({ fillTheScreen: false })).toBe(480);
  });

  it('keeps frames small on devices reporting little memory', () => {
    expect(decodeWidth({ deviceMemory: 4, fillTheScreen: true })).toBe(360);
    expect(decodeWidth({ deviceMemory: 2, fillTheScreen: false })).toBe(360);
  });
});

describe('frameBytes', () => {
  const bitmaps = (n: number) => Array.from({ length: n }, () => ({}) as ImageBitmap);

  it('counts 4 bytes per pixel per frame', () => {
    const set: FrameSet = { frames: bitmaps(240), fps: 24, duration: 10, width: 480, height: 357, via: 'video' };
    expect(frameBytes(set)).toBe(240 * 480 * 357 * 4); // ~164 MB
  });

  it('counts a frame shown in several slots once (a slow video at 24 fps)', () => {
    const [a, b] = bitmaps(2);
    const set: FrameSet = { frames: [a, a, b, b], fps: 24, duration: 4 / 24, width: 10, height: 10, via: 'webcodecs' };
    expect(frameBytes(set)).toBe(2 * 10 * 10 * 4);
  });
});

describe('waitForEvent', () => {
  /** A stand-in for a media element: just events, and an error once it has failed. */
  const fakeMedia = () => Object.assign(new EventTarget(), { error: null as MediaError | null });

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('resolves when the event fires', async () => {
    const el = fakeMedia();
    const done = waitForEvent(el, 'seeked', 1000, 'timed out', () => false);
    el.dispatchEvent(new Event('seeked'));
    await expect(done).resolves.toBeUndefined();
  });

  it('fails on an error event', async () => {
    const el = fakeMedia();
    const done = waitForEvent(el, 'loadeddata', 1000, 'timed out', () => false);
    el.dispatchEvent(new Event('error'));
    await expect(done).rejects.toThrow('Could not load video');
  });

  it('times out with the given message', async () => {
    const el = fakeMedia();
    const done = waitForEvent(el, 'seeked', 1000, 'Timed out decoding the video.', () => false);
    vi.advanceTimersByTime(1000);
    await expect(done).rejects.toThrow('Timed out decoding the video.');
  });

  it("doesn't time out while the page is hidden (browsers pause loading then)", async () => {
    const el = fakeMedia();
    let hidden = true;
    let settled = false;
    const done = waitForEvent(el, 'seeked', 1000, 'timed out', () => hidden).finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(5000);
    expect(settled).toBe(false);
    hidden = false; // back in view: the timeout runs again from here
    el.dispatchEvent(new Event('seeked'));
    await expect(done).resolves.toBeUndefined();
  });

  it('stops listening once settled', async () => {
    const el = fakeMedia();
    const remove = vi.spyOn(el, 'removeEventListener');
    const done = waitForEvent(el, 'seeked', 1000, 'timed out', () => false);
    el.dispatchEvent(new Event('seeked'));
    await done;
    expect(remove).toHaveBeenCalledWith('seeked', expect.any(Function));
    expect(remove).toHaveBeenCalledWith('error', expect.any(Function));
  });
});

describe('downloadVideo', () => {
  /** A response that sends `chunks` (sizes in bytes) one after another, or stalls after them if `stall`. */
  function respond(chunks: number[], { status = 200, stall = false } = {}) {
    const total = chunks.reduce((a, b) => a + b, 0);
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        for (const n of chunks) controller.enqueue(new Uint8Array(n));
        if (!stall) controller.close();
      },
    });
    return new Response(body, { status, headers: { 'content-length': String(total), 'content-type': 'video/mp4' } });
  }

  afterEach(() => vi.unstubAllGlobals());

  it('downloads the whole video, reporting progress', async () => {
    vi.stubGlobal('fetch', async () => respond([100, 300]));
    const progress: number[] = [];
    const blob = await downloadVideo('clip.mp4', (f) => progress.push(f));
    expect(blob.size).toBe(400);
    expect(blob.type).toBe('video/mp4');
    expect(progress).toEqual([0.25, 1]);
  });

  it('reports a missing file', async () => {
    vi.stubGlobal('fetch', async () => respond([], { status: 404 }));
    await expect(downloadVideo('missing.mp4')).rejects.toThrow("Couldn't download the video (HTTP 404).");
  });

  it('gives up on a download that stalls', async () => {
    vi.stubGlobal('fetch', async () => respond([100], { stall: true }));
    await expect(downloadVideo('slow.mp4', undefined, 50)).rejects.toThrow('The video download stalled');
  });
});
