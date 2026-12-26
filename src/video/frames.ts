/**
 * Decodes a short video into an array of frames held in memory.
 *
 * A <video> element can't play backwards and seeks too slowly to scrub every
 * animation frame, so we decode once up front and then draw any frame instantly.
 *
 * MP4s are decoded with WebCodecs where the browser has it (fast, and immune to
 * phone restrictions on loading video); anything else, or a browser without it,
 * falls back to seeking a <video> element frame by frame.
 */

import { NotSupported } from './mp4';
import { decodeWithWebCodecs, webCodecsAvailable } from './webcodecs';

export interface FrameSet {
  frames: ImageBitmap[];
  fps: number;
  duration: number;
  width: number;
  height: number;
  /** How it was decoded. */
  via: 'webcodecs' | 'video';
  /** Where the dancer is in each frame (0..1 across), once worked out: see focus.ts. */
  focus?: Float32Array;
}

export interface ExtractOptions {
  fps: number;
  /** Frames are scaled down to at most this width to save memory. */
  maxWidth: number;
  /** Longer videos are truncated: memory use grows with length. */
  maxDuration: number;
  onProgress?: (fraction: number) => void;
}

// 480 px wide keeps a 10 s clip to ~165 MB of decoded frames (640 px: ~290 MB).
const DEFAULTS: ExtractOptions = { fps: 24, maxWidth: 480, maxDuration: 20 };

export async function extractFrames(src: string, opts: Partial<ExtractOptions> = {}): Promise<FrameSet> {
  const o = { ...DEFAULTS, ...opts };
  // Download the whole clip first, then decode it from memory. Your own videos are already in memory (blob: URLs).
  const local = src.startsWith('blob:');
  const blob = local ? await (await fetch(src)).blob() : await downloadVideo(src, (f) => o.onProgress?.(f * DOWNLOAD_SHARE));
  const decode = { ...o, onProgress: (f: number) => o.onProgress?.(local ? f : DOWNLOAD_SHARE + f * (1 - DOWNLOAD_SHARE)) };

  let webCodecsError: Error | null = null;
  if (webCodecsAvailable()) {
    try {
      return await decodeWithWebCodecs(await blob.arrayBuffer(), decode);
    } catch (err) {
      if (!(err instanceof NotSupported)) webCodecsError = err as Error; // a real failure: still try the other way
    }
  }
  try {
    return await decodeWithVideoElement(blob, decode);
  } catch (err) {
    const e = err as Error;
    if (webCodecsError) e.message = `${webCodecsError.message} Then with a video element: ${e.message}`;
    throw e;
  }
}

/** Decode by seeking a <video> element to each frame in turn and copying it. */
async function decodeWithVideoElement(blob: Blob, o: ExtractOptions): Promise<FrameSet> {
  const url = URL.createObjectURL(blob);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const frames: ImageBitmap[] = [];
  let count = 0;
  try {
    // Only the metadata (size and length) is needed before seeking.
    const opened = waitForEvent(video, 'loadedmetadata', LOAD_TIMEOUT_MS, 'Timed out opening the video.');
    video.src = url;
    await opened;

    const duration = Math.min(video.duration, o.maxDuration);
    const scale = Math.min(1, o.maxWidth / video.videoWidth);
    const width = Math.round(video.videoWidth * scale);
    const height = Math.round(video.videoHeight * scale);
    count = Math.max(1, Math.floor(duration * o.fps));

    for (let i = 0; i < count; i++) {
      // Aim for the middle of each frame's time slot to avoid landing on a boundary.
      await seek(video, (i + 0.5) / o.fps);
      frames.push(await createImageBitmap(video, { resizeWidth: width, resizeHeight: height, resizeQuality: 'medium' }));
      o.onProgress?.((i + 1) / count);
    }
    return { frames, fps: o.fps, duration: count / o.fps, width, height, via: 'video' };
  } catch (err) {
    // Say where it got stuck, so a screenshot of the message is enough to go on.
    const where = count ? `frame ${frames.length + 1} of ${count}, ` : '';
    const e = err as Error;
    e.message = `${e.message} (${where}video state ${video.readyState}/4)`;
    frames.forEach((f) => f.close());
    throw e;
  } finally {
    // Always let go of the video, even on failure: phones have only a few decoders to go round.
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

/** Share of the progress bar for downloading (the rest is decoding). */
const DOWNLOAD_SHARE = 0.3;
/** Give up on a download that receives nothing for this long. */
const DOWNLOAD_STALL_MS = 20_000;

/** Download a video into memory, reporting progress, and failing if it stalls. */
export async function downloadVideo(src: string, onProgress?: (fraction: number) => void, stallMs = DOWNLOAD_STALL_MS): Promise<Blob> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stalled = false;
  let reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | undefined;
  const stallError = () => new Error('The video download stalled. Check your connection and try again.');
  const waitForData = () => {
    clearTimeout(timer);
    timer = setTimeout(function expire() {
      if (typeof document !== 'undefined' && document.hidden) {
        timer = setTimeout(expire, stallMs); // paused in the background, not stalled
        return;
      }
      stalled = true;
      abort.abort();
      reader?.cancel().catch(() => {}); // ends a pending read, in case aborting didn't
    }, stallMs);
  };
  try {
    waitForData();
    const res = await fetch(src, { signal: abort.signal });
    if (!res.ok) throw new Error(`Couldn't download the video (HTTP ${res.status}).`);
    const total = Number(res.headers.get('content-length')) || 0;
    const type = res.headers.get('content-type') ?? '';
    if (!res.body) return await res.blob();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let received = 0;
    reader = res.body.getReader();
    for (;;) {
      waitForData();
      const { done, value } = await reader.read();
      if (stalled) throw stallError();
      if (done) break;
      chunks.push(value);
      received += value.length;
      if (total) onProgress?.(Math.min(1, received / total));
    }
    return new Blob(chunks, { type });
  } catch (err) {
    throw stalled ? stallError() : err;
  } finally {
    clearTimeout(timer);
  }
}

const LOAD_TIMEOUT_MS = 10_000;
const SEEK_TIMEOUT_MS = 5_000;

/** Seek and wait for the frame. A seek that stalls (it happens on phones) is asked for again once before giving up. */
async function seek(video: HTMLVideoElement, time: number): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const seeked = waitForEvent(video, 'seeked', SEEK_TIMEOUT_MS, 'Timed out decoding the video.');
    if (attempt === 1) {
      video.currentTime = time;
    } else {
      // A stalled phone decoder can often be woken by starting playback (allowed, as it's muted).
      // Then nudge the time: some browsers ignore a seek to where they already think they are.
      await video.play().catch(() => {});
      video.pause();
      video.currentTime = time + 0.001;
    }
    try {
      return await seeked;
    } catch (err) {
      if (attempt >= 2 || video.error) throw err;
    }
  }
}

/** Try each source in turn (e.g. MP4, then WebM) and decode the first that opens. */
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

/**
 * Frame width to decode at. Every frame is held uncompressed (width × height × 4
 * bytes), so this trades sharpness for memory: the clips' full 640 px in full
 * screen (a phone held upright shows a slice of the frame the height of the
 * screen, each film pixel ~5 screen pixels across) and for "Fill the screen",
 * whose big panels show each pixel twice the size; 480 in the page; and 360 on
 * devices that report little memory.
 */
export function decodeWidth({ deviceMemory, fillTheScreen, fullScreen = false }: { deviceMemory?: number; fillTheScreen: boolean; fullScreen?: boolean }): number {
  if (deviceMemory !== undefined && deviceMemory <= 4) return 360;
  return fillTheScreen || fullScreen ? 640 : 480;
}

/** Which frames to show for a time, and how much to blend towards the next one. */
export function framesAt(time: number, fps: number, count: number): { a: number; b: number; mix: number } {
  const pos = Math.max(0, Math.min(time * fps - 0.5, count - 1));
  const a = Math.floor(pos);
  const b = Math.min(a + 1, count - 1);
  return { a, b, mix: pos - a };
}

/** Which part of the frame to draw (from sx, sw wide, full height), and where on the canvas and how big. */
export interface DrawArea {
  sx: number;
  sw: number;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

/**
 * Draw the frame for `time`, cross-fading adjacent frames so slow motion stays
 * smooth: the whole frame over the whole canvas, or part of it into an area.
 */
export function drawFrameAt(ctx: CanvasRenderingContext2D, set: FrameSet, time: number, area?: DrawArea): number {
  const { a, b, mix } = framesAt(time, set.fps, set.frames.length);
  const { sx, sw, dx, dy, dw, dh } = area ?? { sx: 0, sw: set.width, dx: 0, dy: 0, dw: ctx.canvas.width, dh: ctx.canvas.height };
  ctx.globalAlpha = 1;
  ctx.drawImage(set.frames[a], sx, 0, sw, set.height, dx, dy, dw, dh);
  if (mix > 0.05 && b !== a) {
    ctx.globalAlpha = mix;
    ctx.drawImage(set.frames[b], sx, 0, sw, set.height, dx, dy, dw, dh);
    ctx.globalAlpha = 1;
  }
  return mix < 0.5 ? a : b;
}

/** Memory held by a decoded clip: every frame is stored uncompressed as RGBA (a frame shown in several slots once). */
export function frameBytes(set: FrameSet): number {
  return new Set(set.frames).size * set.width * set.height * 4;
}

export function disposeFrames(set: FrameSet): void {
  new Set(set.frames).forEach((f) => f.close());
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
