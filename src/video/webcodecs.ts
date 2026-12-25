/**
 * Decodes an MP4 into frames with WebCodecs: feed the compressed frames to a
 * VideoDecoder and keep what comes out. No <video> element is involved, so
 * phone restrictions on loading video (iPhone Low Power or Low Data Mode won't
 * load a video until it's tapped) don't apply, and it is much faster than
 * seeking a video 240 times.
 */

import { NotSupported, parseMp4 } from './mp4';
import type { ExtractOptions, FrameSet } from './frames';

/** Give up if the decoder produces nothing for this long. */
const STALL_MS = 10_000;
/** Frames to hold back in case the decoder hands them over slightly out of display order. */
const REORDER = 4;
/**
 * Frames fed to the decoder at a time, with a pause between (ms) for the page to
 * draw. Fed all at once, the decoder hands back a clip's 240 frames in a burst,
 * and scaling them all queues so much graphics work that the page stalls for a
 * fifth of a second (half a second on a phone) the next time it draws.
 */
export const BATCH = 6;
export const PAUSE_MS = 16;

export function webCodecsAvailable(): boolean {
  return typeof VideoDecoder !== 'undefined' && typeof EncodedVideoChunk !== 'undefined';
}

export async function decodeWithWebCodecs(buffer: ArrayBuffer, o: ExtractOptions): Promise<FrameSet> {
  const track = parseMp4(buffer);
  const config: VideoDecoderConfig = {
    codec: track.codec,
    description: track.description,
    codedWidth: track.width,
    codedHeight: track.height,
  };
  const support = await VideoDecoder.isConfigSupported(config).catch(() => ({ supported: false }));
  if (!support.supported) throw new NotSupported(`This browser's WebCodecs can't decode ${track.codec}`);

  const duration = Math.min(track.duration, o.maxDuration);
  const count = Math.max(1, Math.floor(duration * o.fps));
  const scale = Math.min(1, o.maxWidth / track.width);
  const width = Math.round(track.width * scale);
  const height = Math.round(track.height * scale);

  // Slot i shows the latest frame whose display time is at or before the middle of the slot.
  const slots: ImageBitmap[] = [];
  const kept = new Set<ImageBitmap>();
  let previous: ImageBitmap | null = null;
  const pending: { time: number; bitmap: ImageBitmap }[] = [];
  const place = ({ time, bitmap }: { time: number; bitmap: ImageBitmap }) => {
    while (previous && slots.length < count && (slots.length + 0.5) / o.fps < time) {
      slots.push(previous);
      kept.add(previous);
    }
    if (previous && !kept.has(previous)) previous.close(); // never shown at this frame rate
    previous = bitmap;
    o.onProgress?.(slots.length / count);
  };

  let failure: Error | null = null;
  let lastOutput = Date.now();
  let converting = Promise.resolve();
  const decoder = new VideoDecoder({
    output: (frame) => {
      lastOutput = Date.now();
      const time = frame.timestamp / 1e6;
      // Scale it onto its own small canvas and let the decoder have the frame back at once
      // (decoders have only a few frames to go round).
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d')!.drawImage(frame, 0, 0, width, height);
      frame.close();
      const bitmap = createImageBitmap(canvas);
      converting = converting.then(async () => {
        pending.push({ time, bitmap: await bitmap });
        pending.sort((a, b) => a.time - b.time);
        if (pending.length > REORDER) place(pending.shift()!);
      });
    },
    error: (e) => {
      failure = e;
    },
  });

  try {
    decoder.configure(config);
    let fed = 0;
    for (const s of track.samples) {
      // Frames well past the end aren't needed (keep going to the next keyframe, as earlier frames may depend on them).
      if (s.key && s.time > duration + 1) break;
      decoder.decode(
        new EncodedVideoChunk({
          type: s.key ? 'key' : 'delta',
          timestamp: Math.round(s.time * 1e6),
          duration: Math.round(s.duration * 1e6),
          data: new Uint8Array(buffer, s.offset, s.size),
        }),
      );
      if (++fed % BATCH === 0) await new Promise((r) => setTimeout(r, PAUSE_MS));
    }
    await withWatchdog(decoder.flush(), () => lastOutput);
    await converting;
    if (failure) throw failure;
    pending.forEach(place);
    while (previous && slots.length < count) {
      slots.push(previous);
      kept.add(previous);
    }
    if (previous && !kept.has(previous)) (previous as ImageBitmap).close();
    if (slots.length === 0) throw new Error('The video decoded to no frames.');
    return { frames: slots, fps: o.fps, duration: count / o.fps, width, height, via: 'webcodecs' };
  } catch (err) {
    await converting.catch(() => {});
    new Set([...slots, ...pending.map((p) => p.bitmap), ...(previous ? [previous] : [])]).forEach((b) => b.close());
    throw failure ?? err;
  } finally {
    if (decoder.state !== 'closed') decoder.close();
  }
}

/** Wait for `work`, failing if no frame comes out for STALL_MS (time the page is hidden doesn't count). */
function withWatchdog<T>(work: Promise<T>, lastOutput: () => number): Promise<T> {
  let timer: ReturnType<typeof setInterval>;
  let lastSeen = Date.now();
  const watchdog = new Promise<never>((_, reject) => {
    timer = setInterval(() => {
      if (document.hidden) lastSeen = Date.now(); // browsers pause decoding in the background
      else if (Date.now() - Math.max(lastOutput(), lastSeen) > STALL_MS) reject(new Error('Timed out decoding the video.'));
    }, 500);
  });
  return Promise.race([work, watchdog]).finally(() => clearInterval(timer));
}
