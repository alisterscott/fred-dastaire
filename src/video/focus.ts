/**
 * Where the dancer is in each frame, so a crop can follow him (a phone held
 * upright shows only an upright slice of the frame; chorus panels show its
 * middle three quarters).
 *
 * No person detection: the dancer is what moves. Each frame is compared with
 * the one before (as small greyscale thumbnails) and the horizontal middle of
 * the movement is taken (a weighted median, so a bit of movement elsewhere,
 * like a violinist's bow, doesn't pull it far). Frames where nearly everything
 * moves (the camera panning) or nothing does (a held pose) are filled in from
 * their neighbours. Then the path is smoothed like a camera operator would.
 *
 * The result is indexed by frame, so the crop is a function of the clip's time:
 * it moves the same way whether the clip plays forwards, backwards or rocks.
 */

import type { FrameSet } from './frames';

/** Thumbnail width for finding movement: plenty to place a dancer, quick to compare. */
const THUMB_WIDTH = 96;
/** Change in brightness (0..255) that counts as movement rather than film grain. */
const THRESHOLD = 20;
/** Share of the picture moving at once above which it's the camera moving, not the dancer. */
const PAN = 0.5;
/** Share of the picture that must move to say where: less is grain, or a held pose. */
const MIN_MOVE = 0.004;
/** Smoothing of the path (Gaussian, seconds): steady like a camera operator, without lagging behind. */
const SMOOTH_SEC = 0.35;

/** Frames to convert before letting the page draw again: the beat tracker misses beats if the page stalls. */
const FRAMES_PER_SLICE = 12;

/** Where the dancer is in each frame of a decoded clip (in the browser), worked out a few frames at a time. */
export async function findDancer(set: FrameSet): Promise<Float32Array> {
  const { frames, width, height } = await thumbnails(set);
  return focusTrack(frames, width, height, set.fps);
}

/** Greyscale thumbnails of the frames. A frame shown in several slots is only converted once. */
async function thumbnails(set: FrameSet, width = THUMB_WIDTH): Promise<{ frames: Uint8Array[]; width: number; height: number }> {
  const height = Math.max(1, Math.round((set.height * width) / set.width));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const done = new Map<ImageBitmap, Uint8Array>();
  const frames: Uint8Array[] = [];
  for (const bitmap of set.frames) {
    let luma = done.get(bitmap);
    if (!luma) {
      if (done.size % FRAMES_PER_SLICE === FRAMES_PER_SLICE - 1) await new Promise((r) => setTimeout(r, 0));
      ctx.drawImage(bitmap, 0, 0, width, height);
      const rgba = ctx.getImageData(0, 0, width, height).data;
      luma = new Uint8Array(width * height);
      for (let i = 0; i < luma.length; i++) luma[i] = (rgba[i * 4] * 77 + rgba[i * 4 + 1] * 150 + rgba[i * 4 + 2] * 29) >> 8;
      done.set(bitmap, luma);
    }
    frames.push(luma);
  }
  return { frames, width, height };
}

/**
 * The dancer's horizontal position in each frame, from 0 (left edge) to 1
 * (right edge), smoothed. Frames are greyscale, `width` × `height`, row by row.
 */
export function focusTrack(frames: Uint8Array[], width: number, height: number, fps: number): Float32Array {
  const raw = frames.map((frame, i) => movementCentre(frame, frames[i - 1] ?? frames[i + 1], width, height));
  return smooth(fillGaps(raw), SMOOTH_SEC * fps);
}

/** What changed between two frames: how much in each column, in all, and the area looked at. */
function movement(a: Uint8Array, b: Uint8Array, width: number, height: number) {
  const moved = (i: number) => Math.abs(a[i] - b[i]) > THRESHOLD;
  const columns = new Float64Array(width);
  let total = 0;
  for (let y = 0; y + 1 < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      // Only where the pixel below moved too: a dancer is tall, grain is speckled.
      if (moved(i) && moved(i + width)) {
        columns[x]++;
        total++;
      }
    }
  }
  return { columns, total, area: width * (height - 1) };
}

/** The horizontal middle of what changed between two frames (0..1), or null if it can't tell. */
function movementCentre(a: Uint8Array, b: Uint8Array | undefined, width: number, height: number): number | null {
  if (!b) return null;
  const { columns, total, area } = movement(a, b, width, height);
  if (total < MIN_MOVE * area || total > PAN * area) return null; // a held pose (or grain), or the camera moving
  // Weighted median: halfway between the column where the first half of the movement ends and
  // where the second half starts (a figure moving changes its leading and trailing edges equally).
  let sum = 0;
  let lower = -1;
  for (let x = 0; x < width; x++) {
    sum += columns[x];
    if (lower < 0 && sum >= total / 2) lower = x;
    if (sum > total / 2) return ((lower + x) / 2 + 0.5) / width;
  }
  return 0.5;
}

/**
 * How lively a clip is: the share of the picture (in %) that moves in one beat
 * of its dance. Per beat, because the app plays a clip one dance beat per music
 * beat, whatever its speed. Frames where the camera moves are left out.
 */
export function liveliness(frames: Uint8Array[], width: number, height: number, fps: number, bpm: number): number {
  let sum = 0;
  let count = 0;
  for (let i = 1; i < frames.length; i++) {
    const { total, area } = movement(frames[i], frames[i - 1], width, height);
    if (total > PAN * area) continue;
    sum += total / area;
    count++;
  }
  const framesPerBeat = (fps * 60) / bpm;
  return count ? (100 * sum * framesPerBeat) / count : 0;
}

/** Fill frames we couldn't place from their neighbours (in between: a straight line; at the ends: the nearest). */
export function fillGaps(raw: (number | null)[]): Float32Array {
  const out = new Float32Array(raw.length).fill(0.5);
  const known = raw.flatMap((v, i) => (v === null ? [] : [i]));
  if (!known.length) return out;
  for (let i = 0; i < raw.length; i++) {
    const next = known.find((k) => k >= i);
    const prev = [...known].reverse().find((k) => k <= i);
    if (prev === undefined) out[i] = raw[next!]!;
    else if (next === undefined || next === prev) out[i] = raw[prev]!;
    else out[i] = raw[prev]! + ((raw[next]! - raw[prev]!) * (i - prev)) / (next - prev);
  }
  return out;
}

/** Gaussian smoothing over `sigma` frames, looking both ways (so it doesn't lag), holding the ends. */
export function smooth(track: Float32Array, sigma: number): Float32Array {
  if (sigma <= 0) return track.slice();
  const radius = Math.ceil(sigma * 3);
  const weights = Array.from({ length: radius * 2 + 1 }, (_, k) => Math.exp(-((k - radius) ** 2) / (2 * sigma * sigma)));
  const out = new Float32Array(track.length);
  for (let i = 0; i < track.length; i++) {
    let sum = 0;
    let weight = 0;
    for (let k = -radius; k <= radius; k++) {
      const j = Math.min(track.length - 1, Math.max(0, i + k));
      sum += track[j] * weights[k + radius];
      weight += weights[k + radius];
    }
    out[i] = sum / weight;
  }
  return out;
}

/**
 * Where a crop `cropWidth` pixels wide should start, to centre on the dancer at
 * this clip time, kept inside the frame. Frames are looked up as framesAt does.
 */
export function cropStart(track: Float32Array, time: number, fps: number, frameWidth: number, cropWidth: number): number {
  const n = track.length;
  const pos = Math.max(0, Math.min(time * fps - 0.5, n - 1));
  const a = Math.floor(pos);
  const b = Math.min(a + 1, n - 1);
  const centre = (track[a] + (track[b] - track[a]) * (pos - a)) * frameWidth;
  return Math.max(0, Math.min(frameWidth - cropWidth, centre - cropWidth / 2));
}
