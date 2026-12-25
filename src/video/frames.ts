/**
 * Decodes a short video into an array of frames held in memory.
 *
 * A <video> element can't play backwards and seeks too slowly to scrub every
 * animation frame, so we decode once up front and then draw any frame instantly.
 */

export interface FrameSet {
  frames: ImageBitmap[];
  fps: number;
  duration: number;
  width: number;
  height: number;
}

export interface ExtractOptions {
  fps: number;
  /** Frames are scaled down to at most this width to save memory. */
  maxWidth: number;
  /** Longer videos are truncated: memory use grows with length. */
  maxDuration: number;
  onProgress?: (fraction: number) => void;
}

// 480 px wide keeps a 10 s clip to ~165 MB of decoded frames.
const DEFAULTS: ExtractOptions = { fps: 24, maxWidth: 480, maxDuration: 20 };

export async function extractFrames(src: string, opts: Partial<ExtractOptions> = {}): Promise<FrameSet> {
  const o = { ...DEFAULTS, ...opts };
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const frames: ImageBitmap[] = [];
  try {
    const loaded = waitForEvent(video, 'loadeddata', LOAD_TIMEOUT_MS, 'Timed out loading the video. This browser may not support it; try Chrome.');
    video.src = src;
    await loaded;

    const duration = Math.min(video.duration, o.maxDuration);
    const scale = Math.min(1, o.maxWidth / video.videoWidth);
    const width = Math.round(video.videoWidth * scale);
    const height = Math.round(video.videoHeight * scale);
    const count = Math.max(1, Math.floor(duration * o.fps));

    for (let i = 0; i < count; i++) {
      // Aim for the middle of each frame's time slot to avoid landing on a boundary.
      await seek(video, (i + 0.5) / o.fps);
      frames.push(await createImageBitmap(video, { resizeWidth: width, resizeHeight: height, resizeQuality: 'medium' }));
      o.onProgress?.((i + 1) / count);
    }
    return { frames, fps: o.fps, duration: count / o.fps, width, height };
  } catch (err) {
    frames.forEach((f) => f.close());
    throw err;
  } finally {
    // Always let go of the video, even on failure: phones have only a few decoders to go round.
    video.removeAttribute('src');
    video.load();
  }
}

const LOAD_TIMEOUT_MS = 10_000;
const SEEK_TIMEOUT_MS = 5_000;

/** Seek and wait for the frame. A seek that stalls (it happens on phones) is asked for again once before giving up. */
async function seek(video: HTMLVideoElement, time: number): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const seeked = waitForEvent(video, 'seeked', SEEK_TIMEOUT_MS, 'Timed out decoding the video.');
    // On the retry, nudge the time: some browsers ignore a seek to where they already think they are.
    video.currentTime = attempt === 1 ? time : time + 0.001;
    try {
      return await seeked;
    } catch (err) {
      if (attempt >= 2 || video.error) throw err;
    }
  }
}

/** Try each source in turn (e.g. WebM, then MP4) and decode the first that opens. */
export async function extractFirstPlayable(srcs: string[], opts: Partial<ExtractOptions> = {}): Promise<FrameSet> {
  let lastError: unknown = new Error('No video given');
  for (const src of srcs) {
    try {
      return await extractFrames(src, opts);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

/** Which frames to show for a time, and how much to blend towards the next one. */
export function framesAt(time: number, fps: number, count: number): { a: number; b: number; mix: number } {
  const pos = Math.max(0, Math.min(time * fps - 0.5, count - 1));
  const a = Math.floor(pos);
  const b = Math.min(a + 1, count - 1);
  return { a, b, mix: pos - a };
}

/** Draw the frame for `time`, cross-fading adjacent frames so slow motion stays smooth. */
export function drawFrameAt(ctx: CanvasRenderingContext2D, set: FrameSet, time: number): number {
  const { a, b, mix } = framesAt(time, set.fps, set.frames.length);
  const { width, height } = ctx.canvas;
  ctx.globalAlpha = 1;
  ctx.drawImage(set.frames[a], 0, 0, width, height);
  if (mix > 0.05 && b !== a) {
    ctx.globalAlpha = mix;
    ctx.drawImage(set.frames[b], 0, 0, width, height);
    ctx.globalAlpha = 1;
  }
  return mix < 0.5 ? a : b;
}

/** Memory held by a decoded clip: every frame is stored uncompressed as RGBA. */
export function frameBytes(set: FrameSet): number {
  return set.frames.length * set.width * set.height * 4;
}

export function disposeFrames(set: FrameSet): void {
  set.frames.forEach((f) => f.close());
}

/**
 * Wait for a media element's event, failing on its error event or after a
 * timeout. The timeout doesn't run out while the page is hidden (e.g. the phone
 * switched to another app), since browsers pause loading then.
 */
export function waitForEvent(
  el: Pick<HTMLMediaElement, 'addEventListener' | 'removeEventListener' | 'error'>,
  event: string,
  timeoutMs: number,
  timeoutMessage: string,
  isHidden: () => boolean = () => document.hidden,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const cleanup = () => {
      clearTimeout(timer);
      el.removeEventListener(event, ok);
      el.removeEventListener('error', fail);
    };
    const ok = () => {
      cleanup();
      resolve();
    };
    const fail = () => {
      cleanup();
      reject(new Error(`Could not load video (${el.error?.message || 'unsupported format'})`));
    };
    const expire = () => {
      if (isHidden()) {
        timer = setTimeout(expire, timeoutMs); // wait for the page to come back
        return;
      }
      cleanup();
      reject(new Error(timeoutMessage));
    };
    timer = setTimeout(expire, timeoutMs);
    el.addEventListener(event, ok);
    el.addEventListener('error', fail);
  });
}
