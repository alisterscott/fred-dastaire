/**
 * The audio-thread side of the analysis: an AudioWorklet that hears every
 * sample and posts SoundFrames to the page in small batches. If the page is
 * busy they wait in its message queue; none are lost.
 *
 * The page sends 'reset' when a new source starts.
 */

import { SoundAnalyser, type SoundFrame } from './analysis';

// The AudioWorklet global scope (not in TypeScript's DOM types).
declare const sampleRate: number;
declare const currentFrame: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

/** Frames to collect before posting (~50 ms): fewer messages, still prompt. */
const BATCH = 3;

class SoundAnalysisProcessor extends AudioWorkletProcessor {
  private analyser = new SoundAnalyser(sampleRate);
  private pending: SoundFrame[] = [];
  private mono = new Float32Array(128);

  constructor() {
    super();
    this.port.onmessage = (e) => {
      if (e.data === 'reset') {
        this.analyser.reset();
        this.pending = [];
      }
    };
  }

  process(inputs: Float32Array[][]): boolean {
    const channels = inputs[0];
    if (channels?.length) {
      // Mix to mono, as an AnalyserNode does.
      const n = channels[0].length;
      if (this.mono.length !== n) this.mono = new Float32Array(n);
      this.mono.fill(0);
      for (const ch of channels) for (let i = 0; i < n; i++) this.mono[i] += ch[i] / channels.length;
      this.pending.push(...this.analyser.push(this.mono, currentFrame));
      if (this.pending.length >= BATCH) {
        this.port.postMessage(this.pending);
        this.pending = [];
      }
    }
    return true; // keep running while the page is open
  }
}

registerProcessor('sound-analysis', SoundAnalysisProcessor);
