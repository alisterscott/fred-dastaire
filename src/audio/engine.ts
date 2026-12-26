/**
 * Glues Web Audio to the pure tempo logic. The sound is analysed on the audio
 * thread (soundWorklet.ts), which hears every sample however busy the page is;
 * each animation frame, the results that arrived meanwhile feed the tempo
 * tracker and the Auto style, and the beat clock moves on.
 *
 * Where the worklet can't load, an AnalyserNode is read once per animation
 * frame instead (as before): that misses beats when the page stalls.
 */

import { BeatSignals } from './onset';
import type { AudioSource } from './sources';
import {
  ESTIMATE_INTERVAL,
  FFT_SIZE,
  FrameQueue,
  LEVEL_BINS,
  LEVEL_DECAY,
  SILENCE_LEVEL,
  bandLevel,
  bandProfile,
  heldLevel,
  silenceSince,
  type SoundFrame,
} from './analysis';
import workletUrl from './soundWorklet?worker&url';
import { TempoTracker, type TempoEstimate } from '../sync/tempo';
import { BeatClock } from '../sync/beatClock';
import { EnergyTracker, meanSquare } from '../sync/autoStyle';
import { SectionDetector } from '../sync/sections';

/** Silence (s) after which the next music is a new song: the tempo tracker forgets the last one's tempo.
 *  (Counted once the held level has fallen away, a few seconds after the music stops.) */
const NEW_SONG_SILENCE = 1.5;
/** The longest the recorded music can be held back (s): more than the sync offset's range. */
const MAX_RECORDING_DELAY = 1;

export class AudioEngine {
  readonly ctx: AudioContext;
  readonly analyser: AnalyserNode;
  readonly onsets = new BeatSignals();
  readonly tempo = new TempoTracker();
  readonly clock = new BeatClock();
  /** How loud the music is now against its loud parts, for the Auto style. */
  readonly energy = new EnergyTracker();
  /** Where the music moves into a new section, for the shuffle to cut there. */
  readonly sections = new SectionDetector();

  source: AudioSource | null = null;
  lastEstimate: TempoEstimate | null = null;
  /** Input level (0..255, peak-held), for the UI meter and the silence check. */
  level = 0;
  /** Where the sound is analysed: on the audio thread, or (if the worklet couldn't load) by the page. */
  analysis: 'audio thread' | 'page' = 'page';

  private spectrum: Uint8Array<ArrayBuffer>;
  private waveform: Float32Array<ArrayBuffer>;
  private worklet: AudioWorkletNode | null = null;
  private workletReady: Promise<void>;
  /** Analyses from the audio thread, waiting for the next animation frame. */
  private arrived = new FrameQueue();
  private lastFrameTime: number | null = null;
  private lastEstimateAt = -Infinity;
  /** The beat (of the clock) the latest new section began on, until taken. */
  private newSection: number | null = null;
  /** When the input went silent (audio-clock time), or null while there's sound. */
  private silentSince: number | null = null;
  /** The music on its way to recordings (through a delay, then a stream): made for the first one, and fed every source from then on. */
  private recordIn: DelayNode | null = null;
  private recordOut: MediaStreamAudioDestinationNode | null = null;

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = FFT_SIZE;
    // No smoothing: we want sharp attacks.
    this.analyser.smoothingTimeConstant = 0;
    this.spectrum = new Uint8Array(this.analyser.frequencyBinCount);
    this.waveform = new Float32Array(this.analyser.fftSize);
    this.workletReady = this.loadWorklet();
  }

  private async loadWorklet(): Promise<void> {
    try {
      await this.ctx.audioWorklet.addModule(workletUrl);
      const node = new AudioWorkletNode(this.ctx, 'sound-analysis', { numberOfInputs: 1, numberOfOutputs: 1 });
      node.port.onmessage = (e: MessageEvent<SoundFrame[]>) => {
        if (this.source) this.arrived.add(e.data);
      };
      // If it ever fails, carry on the old way rather than stop finding beats.
      node.onprocessorerror = (err) => {
        console.warn('The audio-thread analysis stopped; analysing on the page instead:', err);
        this.worklet = null;
        this.analysis = 'page';
        this.source?.node.connect(this.analyser);
      };
      // Connected (silently) to the speakers, so the browser keeps it running.
      const mute = this.ctx.createGain();
      mute.gain.value = 0;
      node.connect(mute).connect(this.ctx.destination);
      this.worklet = node;
      this.analysis = 'audio thread';
    } catch (err) {
      console.warn('Analysing the sound on the page instead of the audio thread:', err);
    }
  }

  async use(open: (ctx: AudioContext) => Promise<AudioSource>): Promise<AudioSource> {
    // Start both while still handling the tap that asked for them: phones only let audio
    // start (and browsers only show permission prompts) in direct response to one.
    const resumed = this.ctx.resume();
    const src = await open(this.ctx);
    await resumed;
    await this.workletReady;
    this.stop();
    src.node.connect(this.worklet ?? this.analyser);
    if (this.recordIn) src.node.connect(this.recordIn);
    this.source = src;
    return src;
  }

  /** The music, whatever the source, as a stream to record (silent until some is connected). */
  recordingAudio(): MediaStream {
    if (!this.recordIn || !this.recordOut) {
      this.recordIn = this.ctx.createDelay(MAX_RECORDING_DELAY);
      this.recordOut = this.ctx.createMediaStreamDestination();
      this.recordIn.connect(this.recordOut);
      this.source?.node.connect(this.recordIn);
    }
    void this.ctx.resume(); // (called from a click: the audio may not have started yet)
    return this.recordOut.stream;
  }

  /**
   * Hold back the recorded music (s), to stay in step with the dancer where the sync offset holds him back to make up
   * for slow speakers (e.g. Bluetooth): the recording hears the music before the speakers play it.
   */
  get recordingDelay(): number {
    return this.recordIn?.delayTime.value ?? 0;
  }

  setRecordingDelay(sec: number): void {
    if (this.recordIn) this.recordIn.delayTime.value = Math.min(Math.max(sec, 0), MAX_RECORDING_DELAY);
  }

  stop(): void {
    this.source?.stop();
    this.source = null;
    this.onsets.reset();
    this.worklet?.port.postMessage('reset');
    this.arrived.take();
    this.lastFrameTime = null;
    this.tempo.reset();
    this.lastEstimate = null;
    this.level = 0;
    this.energy.reset();
    this.sections.reset();
    this.newSection = null;
    this.silentSince = null;
  }

  /** The beat (of the clock) a new section of the music began on, if one has since the last call. */
  takeSection(): number | null {
    const beat = this.newSection;
    this.newSection = null;
    return beat;
  }

  /** Audio-clock time, shifted back by half the FFT window (when the analysed sound happened). */
  get now(): number {
    return this.ctx.currentTime - FFT_SIZE / this.ctx.sampleRate / 2;
  }

  tick(): void {
    const now = this.now;
    if (this.source) {
      if (this.worklet) {
        for (const frame of this.arrived.take()) this.take(frame);
      } else {
        this.analyser.getByteFrequencyData(this.spectrum);
        this.analyser.getFloatTimeDomainData(this.waveform);
        const lower = this.spectrum.subarray(0, LEVEL_BINS);
        this.take({
          time: now,
          ...this.onsets.push(lower),
          level: bandLevel(lower, LEVEL_BINS),
          power: meanSquare(this.waveform),
          bands: bandProfile(this.spectrum),
        });
      }

      // A gap between songs: start the next one afresh, rather than holding on to this one's tempo. The tracker is
      // kept empty until the music comes back, so the new song isn't judged on its first second padded out with silence.
      this.silentSince = silenceSince(this.silentSince, this.level, now);
      if (this.silentSince !== null && now - this.silentSince >= NEW_SONG_SILENCE) this.tempo.reset();

      if (now - this.lastEstimateAt >= ESTIMATE_INTERVAL) {
        this.lastEstimateAt = now;
        this.lastEstimate = this.level < SILENCE_LEVEL ? null : this.tempo.estimate();
        this.clock.update(this.lastEstimate, now);
      }
    } else {
      this.level = 0;
    }
    this.clock.advance(now);
  }

  /** One analysis of the sound: the level, the power (for Auto), the onset strength (for the tempo) and its profile (for sections). */
  private take(frame: SoundFrame): void {
    const dt = this.lastFrameTime === null ? 0 : Math.max(0, frame.time - this.lastFrameTime);
    this.lastFrameTime = frame.time;
    this.level = heldLevel(this.level, frame.level, dt, LEVEL_DECAY);
    // Silence isn't a quiet passage: only music counts towards loudness.
    if (this.level >= SILENCE_LEVEL) this.energy.push(frame.power, dt);
    this.tempo.addSample(frame.time, frame.onset, frame.accent);
    // Sections only make sense in beats, so only while following a tempo.
    const { clock } = this;
    if (clock.bpm > 0 && clock.drive > 0.5 && this.level >= SILENCE_LEVEL) {
      const found = this.sections.push(clock.positionAt(frame.time), frame.bands, clock.bpm);
      if (found !== null) this.newSection = found;
    }
  }
}
