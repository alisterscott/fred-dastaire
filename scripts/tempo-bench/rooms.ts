/**
 * Where the music is heard: straight from a file or tab, or through a phone's
 * microphone from a speaker. A room is the speaker's and microphone's filtering
 * and echo (an ffmpeg audio filter), the music's level and the room's noise.
 */

export interface Room {
  name: string;
  about: string;
  /** ffmpeg audio filter for the speaker, the room's echo and the microphone. */
  filter: string;
  /** Level of the music (RMS, dB full scale). */
  musicDb: number;
  /** Level of the room's noise (pink, RMS, dB full scale); -Infinity for none. */
  noiseDb: number;
}

export const ROOMS: Room[] = [
  { name: 'clean', about: 'a file or tab: the audio itself', filter: 'anull', musicDb: -20, noiseDb: -Infinity },
  {
    name: 'near',
    about: 'a Bluetooth speaker a metre or two away, in a quiet room',
    filter: 'highpass=f=150:poles=2,highpass=f=150:poles=2,lowpass=f=9000,aecho=0.8:0.7:19|37|61:0.35|0.25|0.15',
    musicDb: -32,
    noiseDb: -60,
  },
  {
    name: 'tinny',
    about: "a phone or laptop's own speaker: almost nothing below 400 Hz",
    filter: 'highpass=f=400:poles=2,highpass=f=400:poles=2,lowpass=f=8000,aecho=0.8:0.7:19|37:0.3|0.2',
    musicDb: -36,
    noiseDb: -60,
  },
  {
    name: 'far',
    about: "across a room: thinner, more echo, and the room's noise only 15 dB below the music",
    filter: 'highpass=f=250:poles=2,highpass=f=250:poles=2,lowpass=f=7000,aecho=0.8:0.8:23|47|83|131:0.45|0.35|0.25|0.15',
    musicDb: -40,
    noiseDb: -55,
  },
];

/** Root mean square. */
export function rms(x: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += x[i] * x[i];
  return Math.sqrt(sum / Math.max(1, x.length));
}

/** Repeatable pink noise (Paul Kellet's filter on white noise), roughly unit level. */
export function pinkNoise(length: number, seed = 7): Float32Array {
  let s = seed >>> 0;
  const white = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;
  const out = new Float32Array(length);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < length; i++) {
    const w = white();
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
  }
  return out;
}

/** The (already filtered) music at the room's level, with its noise added. */
export function placeInRoom(music: Float32Array, room: Room): Float32Array {
  const gain = 10 ** (room.musicDb / 20) / (rms(music) || 1);
  const out = new Float32Array(music.length);
  for (let i = 0; i < music.length; i++) out[i] = music[i] * gain;
  if (room.noiseDb > -Infinity) {
    const noise = pinkNoise(music.length);
    const noiseGain = 10 ** (room.noiseDb / 20) / rms(noise);
    for (let i = 0; i < out.length; i++) out[i] += noise[i] * noiseGain;
  }
  return out;
}
