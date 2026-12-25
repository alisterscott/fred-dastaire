/**
 * Rates how lively each clip is, for the shuffle to match clips to the music's
 * energy: the share of the picture that moves in one beat of the dance, found
 * the way the app finds the dancer (src/video/focus.ts). Writes it into
 * public/clips/clips.json as "energy".
 *
 *   npm run clip-energy
 *
 * Run it after adding a clip or changing a clip's "bpm". Needs ffmpeg.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import type { ClipEntry } from '../src/clips/library';
import { liveliness } from '../src/video/focus';

const WIDTH = 96;
// (Paths from the project folder, where npm runs this: the script itself runs from a bundle in node_modules.)
const LIST = 'public/clips/clips.json';

function probe(file: string): { width: number; height: number; fps: number } {
  const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate', '-of', 'json', file]);
  const s = JSON.parse(out.toString()).streams[0];
  const [num, den] = s.r_frame_rate.split('/').map(Number);
  return { width: s.width, height: s.height, fps: num / den };
}

/** Greyscale thumbnails of every frame, as the app makes them. */
function thumbnails(file: string, width: number, height: number): Uint8Array[] {
  const raw = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', file, '-vf', `scale=${width}:${height},format=gray`, '-f', 'rawvideo', '-'], {
    maxBuffer: 1 << 30,
  });
  const size = width * height;
  return Array.from({ length: Math.floor(raw.length / size) }, (_, i) => new Uint8Array(raw.buffer, raw.byteOffset + i * size, size));
}

const entries: ClipEntry[] = JSON.parse(readFileSync(LIST, 'utf8'));
for (const e of entries) {
  if (e.shuffle === false) continue; // (test clips)
  const src = Array.isArray(e.src) ? e.src[0] : e.src;
  const file = `public/${src}`;
  const info = probe(file);
  const height = Math.max(1, Math.round((info.height * WIDTH) / info.width));
  e.energy = Math.round(liveliness(thumbnails(file, WIDTH, height), WIDTH, height, info.fps, e.bpm) * 10) / 10;
  console.log(`${e.energy.toFixed(1).padStart(6)}  ${e.title}`);
}
writeFileSync(LIST, JSON.stringify(entries, null, 2) + '\n');
