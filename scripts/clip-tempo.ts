/**
 * Measures the tempo and first beat of a stretch of film from its original
 * soundtrack, using the same onset detector and tempo tracker as the app.
 * The numbers go into public/clips/clips.json as "bpm" and "firstBeat".
 *
 *   npm run clip-tempo -- <video> <start> <duration>
 *   npm run clip-tempo -- source-video/second-chorus-1940.mp4 4850 10
 *
 * Needs ffmpeg. Analyses audio the way the browser does: a 2048-point FFT with a
 * Blackman window, converted to 0..255 dB values like AnalyserNode, ~60 times a second.
 */
import { execFileSync } from 'node:child_process';
import { BeatSignals } from '../src/audio/onset';
import { TempoTracker } from '../src/sync/tempo';

const RATE = 44100;
const FFT = 2048;
const HOP = Math.round(RATE / 60);
const MIN_DB = -100;
const MAX_DB = -30;

const [video, start, duration] = process.argv.slice(2);
if (!video || !start || !duration) {
  console.error('usage: npm run clip-tempo -- <video> <start seconds> <duration seconds>');
  process.exit(1);
}

const raw = execFileSync(
  'ffmpeg',
  ['-loglevel', 'error', '-ss', start, '-t', duration, '-i', video, '-vn', '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-'],
  { maxBuffer: 1 << 30 },
);
const samples = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);

const window = Float32Array.from({ length: FFT }, (_, i) => {
  const a = (2 * Math.PI * i) / (FFT - 1);
  return 0.42 - 0.5 * Math.cos(a) + 0.08 * Math.cos(2 * a);
});

const signals = new BeatSignals();
const tempo = new TempoTracker({ windowSec: Number(duration) });
const re = new Float64Array(FFT);
const im = new Float64Array(FFT);
const bytes = new Uint8Array(FFT / 2);

for (let pos = 0; pos + FFT <= samples.length; pos += HOP) {
  for (let i = 0; i < FFT; i++) {
    re[i] = samples[pos + i] * window[i];
    im[i] = 0;
  }
  fft(re, im);
  for (let k = 0; k < FFT / 2; k++) {
    const mag = Math.hypot(re[k], im[k]) / FFT;
    const db = 20 * Math.log10(mag || 1e-12);
    bytes[k] = Math.max(0, Math.min(255, Math.round(((db - MIN_DB) / (MAX_DB - MIN_DB)) * 255)));
  }
  // Time of the centre of the analysis window, as the app does.
  const { onset, accent } = signals.push(bytes);
  tempo.addSample((pos + FFT / 2) / RATE, onset, accent);
}

const est = tempo.estimate();
if (!est) {
  console.error('No clear beat found in that stretch.');
  process.exit(1);
}
const period = 60 / est.bpm;
const firstBeat = ((est.beatTime % period) + period) % period;
console.log(JSON.stringify({ bpm: +est.bpm.toFixed(1), firstBeat: +firstBeat.toFixed(3), confidence: +est.confidence.toFixed(2) }));

/** In-place iterative radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(ang * k);
        const wi = Math.sin(ang * k);
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}
