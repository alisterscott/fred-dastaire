/**
 * The tempo tracker's test bench: follows 28 real tracks, straight and as a phone
 * would hear them through a speaker in a room, and scores how well the dancer
 * keeps time. Run it before and after changing the onset detectors, tempo tracker
 * or beat clock, and compare.
 *
 *   npm run tempo-score                          # every track, every room
 *   npm run tempo-score -- --rooms clean,far --style swing --detail
 *   npm run tempo-score -- --tempo '{"challengeSec":2}' --clock '{"jumpConfirmations":2}'
 *
 * The tracks (Kevin MacLeod, incompetech.com, CC BY 4.0) are downloaded into
 * tempo-tracks/ the first time, and each room's spectra are cached there, so later
 * runs take seconds. A change to the spectrum itself needs --fresh.
 * Needs ffmpeg.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { LEVEL_BINS } from '../src/audio/analysis';
import { ROOMS, placeInRoom, type Room } from './tempo-bench/rooms';
import { bassHits, follow, scoreTrack, spectraOf, type FollowOptions, type Spectra, type TrackScore } from './tempo-bench/score';
import { TRACKS, trackUrl, type Track } from './tempo-bench/tracks';

const RATE = 48000;
const DIR = 'tempo-tracks';

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : (process.argv[i + 1] ?? '');
}
const has = (name: string) => process.argv.includes(`--${name}`);

const rooms = flag('rooms')?.split(',').map((name) => ROOMS.find((r) => r.name === name) ?? fail(`no room "${name}" (${ROOMS.map((r) => r.name).join(', ')})`)) ?? ROOMS;
const style = flag('style');
const tracks = TRACKS.filter((t) => !style || style === 'all' || t.style === style);
const options: FollowOptions = { tempo: JSON.parse(flag('tempo') ?? '{}'), clock: JSON.parse(flag('clock') ?? '{}') };

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function download(track: Track): Promise<string> {
  const file = `${DIR}/${track.name}.mp3`;
  if (existsSync(file)) return file;
  mkdirSync(DIR, { recursive: true });
  process.stderr.write(`downloading ${track.name}\n`);
  const response = await fetch(trackUrl(track));
  if (!response.ok) fail(`couldn't download ${track.name}: ${response.status}`);
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  return file;
}

/** The track's spectra as heard in the room, cached. */
async function heard(track: Track, room: Room): Promise<Spectra> {
  const cache = `${DIR}/spectra/${room.name}/${track.name}.bin`;
  if (existsSync(cache) && !has('fresh')) {
    const buf = readFileSync(cache);
    const count = buf.readUInt32LE(0);
    const times = new Float64Array(buf.buffer.slice(buf.byteOffset + 8, buf.byteOffset + 8 + count * 8));
    const spectra = new Uint8Array(buf.buffer.slice(buf.byteOffset + 8 + count * 8, buf.byteOffset + 8 + count * 8 + count * LEVEL_BINS));
    return { times, spectra };
  }
  const mp3 = await download(track);
  process.stderr.write(`analysing ${track.name} (${room.name})\n`);
  const raw = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', mp3, '-af', room.filter, '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
  const music = Float32Array.from(new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4));
  const s = spectraOf(placeInRoom(music, room), RATE);
  mkdirSync(`${DIR}/spectra/${room.name}`, { recursive: true });
  const header = Buffer.alloc(8);
  header.writeUInt32LE(s.times.length, 0);
  writeFileSync(cache, Buffer.concat([header, Buffer.from(s.times.buffer), Buffer.from(s.spectra.buffer)]));
  return s;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

for (const room of rooms) {
  const rows: (TrackScore & { track: string; listed: number })[] = [];
  for (const track of tracks) {
    const s = await heard(track, room);
    const hits = bassHits(room.name === 'clean' ? s : await heard(track, ROOMS[0]));
    rows.push({ track: track.name, listed: track.bpm, ...scoreTrack(follow(s, options), track.bpm, hits) });
  }
  const mean = (k: 'related' | 'exact') => rows.reduce((a, r) => a + r[k], 0) / rows.length;
  // (Near 0 means no clear relation to the bass rather than between its hits: the value says how clear.)
  const offBeat = rows.filter((r) => r.onBeat < 0).map((r) => `${r.track} (${r.onBeat.toFixed(2)})`);
  const never = rows.filter((r) => r.lockSec === null).map((r) => r.track);
  if (has('detail')) {
    console.table(rows.map((r) => ({ track: r.track, listed: r.listed, related: pct(r.related), exact: pct(r.exact), flips: r.flips, 'lock s': r.lockSec?.toFixed(1) ?? '-', 'on beat': r.onBeat.toFixed(2) })));
  }
  console.log(
    `${room.name.padEnd(5)} (${room.about})\n` +
      `      right tempo ${pct(mean('related'))} (exactly ${pct(mean('exact'))}) | flips ${rows.reduce((a, r) => a + r.flips, 0)}` +
      ` | off the beat: ${offBeat.length ? offBeat.join(', ') : 'none'}` +
      (never.length ? ` | never found: ${never.join(', ')}` : ''),
  );
}
