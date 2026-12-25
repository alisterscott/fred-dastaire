// Writes test WAV files with a known tempo: a kick-like thump on every beat and a
// quieter hi-hat on the off-beats. Used as fake microphone / file input in e2e tests.
import { mkdirSync, writeFileSync } from 'node:fs';

const RATE = 48000;

/** `gainAt(seconds)` sets the loudness of each beat (default: all equally loud). */
function clickTrack(bpm, seconds, gainAt = () => 1) {
  const n = RATE * seconds;
  const data = new Float32Array(n);
  const period = (60 / bpm) * RATE;
  let seed = 1;
  const noise = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 31 - 1);
  for (let beat = 0; beat * period < n; beat++) {
    const start = Math.round(beat * period);
    const gain = gainAt(start / RATE);
    // Kick: decaying sine sweeping 150 -> 50 Hz.
    for (let i = 0; i < RATE * 0.15 && start + i < n; i++) {
      const t = i / RATE;
      const f = 50 + 100 * Math.exp(-t * 30);
      data[start + i] += gain * 0.9 * Math.exp(-t * 25) * Math.sin(2 * Math.PI * f * t);
    }
    // Hi-hat on the off-beat: short burst of noise.
    const off = Math.round(start + period / 2);
    for (let i = 0; i < RATE * 0.03 && off + i < n; i++) {
      data[off + i] += gain * 0.15 * Math.exp(-(i / RATE) * 150) * noise();
    }
  }
  return data;
}

function wav(samples) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(RATE, 24);
  buf.writeUInt32LE(RATE * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((s, i) => buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s)) * 32767), 44 + i * 2));
  return buf;
}

export function writeClickTracks(dir = new URL('../e2e/fixtures/', import.meta.url)) {
  mkdirSync(dir, { recursive: true });
  for (const bpm of [100, 120]) {
    writeFileSync(new URL(`click-${bpm}.wav`, dir), wav(clickTrack(bpm, 12)));
  }
  // Loud, then a quiet passage (about -14 dB) from 8 s to 18 s, then loud again to 40 s: for Auto style
  // and for clips that match the energy (which needs time for a couple of cuts after it's loud again).
  const quietMiddle = (t) => (t >= 8 && t < 18 ? 0.2 : 1);
  writeFileSync(new URL('click-120-quiet-middle.wav', dir), wav(clickTrack(120, 40, quietMiddle)));
  // The same beat, and from 20 s (beat 40) an organ chord too: a new section, for cuts on section changes.
  const section = clickTrack(120, 30);
  for (let i = 20 * RATE; i < section.length; i++) {
    const t = i / RATE;
    for (const f of [220, 277.2, 329.6, 440]) section[i] += 0.06 * Math.sin(2 * Math.PI * f * t);
  }
  writeFileSync(new URL('click-120-new-section.wav', dir), wav(section));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  writeClickTracks();
  console.log('wrote e2e/fixtures/click-*.wav');
}
