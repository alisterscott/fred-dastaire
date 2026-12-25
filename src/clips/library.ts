/**
 * The clip library: which clips exist, which are decoded, and which comes next.
 *
 * Decoded frames are big (~165 MB per 10 s clip, ~290 MB in "Fill the screen"), so only the clip on screen and
 * the one planned next are kept in memory; everything else is freed. A clip that
 * fails to decode is dropped from the shuffle, so one bad file can't stall it: at
 * once if it was picked by hand, or after a second try if the shuffle was
 * decoding it in the background (phones sometimes stall for no lasting reason).
 *
 * Decoding is injected, so this logic is unit tested without a browser.
 */

import type { ClipTiming } from '../sync/choreo';
import { suits, type Energy } from '../sync/energyMatch';
import { Rotation } from '../sync/shuffle';
import { disposeFrames, frameBytes, type FrameSet } from '../video/frames';

/** A clip as listed in public/clips/clips.json. */
export interface ClipEntry {
  id: string;
  title: string;
  /** One URL, or several formats to try in order (e.g. WebM then MP4). */
  src: string | string[];
  bpm: number;
  firstBeat: number;
  credit?: string;
  /** Include in shuffle (default true). */
  shuffle?: boolean;
  /** Heading to list the clip under in the clip menu, e.g. "Test". Default: none, at the top. */
  group?: string;
  /** How lively the dancing is, from `npm run clip-energy`: the shuffle matches it to the music's energy. */
  energy?: number;
}

/** A clip in the library: its settings, plus its frames once decoded. */
export interface Clip {
  id: string;
  title: string;
  srcs: string[];
  bpm: number;
  firstBeat: number;
  credit: string;
  shuffle: boolean;
  frames?: FrameSet;
  /** Set once the clip is given up on: it is then left out of the shuffle. */
  failed?: boolean;
  /** Failed decodes since it last decoded. */
  failures?: number;
  /** How lively the dancing is (see ClipEntry). */
  energy?: number;
}

export type Decoder = (srcs: string[], onProgress?: (fraction: number) => void) => Promise<FrameSet>;

/** Times the shuffle tries to decode a clip in the background before leaving it out. */
export const BACKGROUND_TRIES = 2;

export function clipFromEntry(e: ClipEntry, baseURI: string): Clip {
  return {
    id: e.id,
    title: e.title,
    srcs: (Array.isArray(e.src) ? e.src : [e.src]).map((s) => new URL(s, baseURI).href),
    bpm: e.bpm,
    firstBeat: e.firstBeat,
    credit: e.credit ?? '',
    shuffle: e.shuffle ?? true,
    energy: e.energy,
  };
}

export function timingOf(clip: Clip): ClipTiming {
  return { duration: clip.frames?.duration ?? 1, bpm: clip.bpm, firstBeat: clip.firstBeat };
}

export class ClipLibrary {
  readonly clips = new Map<string, Clip>();
  /**
   * Called when a clip can't be decoded. `byHand` says whether it was picked by
   * hand (worth telling the user) or being prepared by the shuffle in the background.
   */
  onError: (clip: Clip, err: Error, byHand: boolean) => void = () => {};

  private rotation: Rotation<Clip>;
  private shuffling = false;
  /** The kind of clip the music wants (null: any). */
  private energy: Energy | null = null;
  /** A clip picked by hand that is still decoding: kept even though it isn't current yet. */
  private choosing: Clip | null = null;
  /** Told how the clip picked by hand is getting on. */
  private onChooseProgress?: (fraction: number) => void;
  private loading = new Map<Clip, Promise<FrameSet | undefined>>();
  /** How far each decode has got, so a clip picked while the shuffle is already decoding it shows its progress. */
  private progress = new Map<Clip, number>();

  constructor(
    private decoder: Decoder,
    rand: () => number = Math.random,
  ) {
    this.rotation = new Rotation<Clip>(rand);
  }

  /** The clip on screen. */
  get current(): Clip | null {
    return this.rotation.current;
  }

  /** The clip shuffle will cut to next, if any. */
  get planned(): Clip | null {
    return this.rotation.planned;
  }

  /** Whether the planned clip has finished decoding, so a cut now would change clips. */
  get nextReady(): boolean {
    return !!this.rotation.planned?.frames;
  }

  add(clip: Clip): void {
    this.clips.set(clip.id, clip);
    this.updatePool();
  }

  /**
   * Pick a clip by hand: decode it, then make it current. Resolves true once it is
   * on screen, or false if it failed or another clip was picked meanwhile.
   */
  async choose(clip: Clip, onProgress?: (fraction: number) => void): Promise<boolean> {
    this.choosing = clip;
    this.onChooseProgress = onProgress;
    if (!clip.frames) onProgress?.(this.progress.get(clip) ?? 0);
    await this.decode(clip);
    if (this.choosing !== clip) return false; // superseded by a later pick
    this.choosing = null;
    this.onChooseProgress = undefined;
    if (!clip.frames) return false;
    this.rotation.choose(clip, this.shuffling);
    this.refreshPlan();
    return true;
  }

  setShuffling(on: boolean): void {
    this.shuffling = on;
    this.rotation.plan(on);
    this.refreshPlan();
  }

  /**
   * What kind of clip the music wants: the next plan picks one that suits it. With
   * `replan`, a clip already planned that doesn't suit is swapped for one that
   * does (only worth it if there's time to decode it before the cut).
   */
  setEnergy(want: Energy | null, replan: boolean): void {
    if (want === this.energy) return;
    this.energy = want;
    this.rotation.suits = (clip) => suits(clip.energy, this.rotation.pool.map((c) => c.energy), want);
    const planned = this.rotation.planned;
    if (replan && this.shuffling && planned && !this.rotation.suits(planned)) {
      this.rotation.plan(true);
      this.refreshPlan();
    }
  }

  /**
   * At a shuffle boundary: cut to the planned clip if it has finished decoding.
   * Returns the new current clip, or null if nothing changed.
   */
  advance(): Clip | null {
    if (!this.shuffling) return null;
    const next = this.rotation.advance((c) => !!c.frames);
    if (next) this.refreshPlan();
    return next;
  }

  /** Clips whose frames are in memory. */
  decoded(): Clip[] {
    return [...this.clips.values()].filter((c) => c.frames);
  }

  decodedBytes(): number {
    return this.decoded().reduce((sum, c) => sum + frameBytes(c.frames!), 0);
  }

  private updatePool(): void {
    this.rotation.pool = [...this.clips.values()].filter((c) => c.shuffle && !c.failed);
  }

  private decode(clip: Clip): Promise<FrameSet | undefined> {
    if (clip.frames) return Promise.resolve(clip.frames);
    let job = this.loading.get(clip);
    if (!job) {
      const onProgress = (fraction: number) => {
        this.progress.set(clip, fraction);
        if (this.choosing === clip) this.onChooseProgress?.(fraction);
      };
      job = this.decoder(clip.srcs, onProgress).then(
        (set) => {
          this.loading.delete(clip);
          this.progress.delete(clip);
          clip.frames = set;
          clip.failures = 0;
          if (clip.failed) {
            clip.failed = false; // a retry worked: let it back into the shuffle
            this.updatePool();
          }
          this.prune(); // it may no longer be wanted by the time it finished
          return set;
        },
        (err: Error) => {
          this.loading.delete(clip); // first, so a retry starts a fresh decode
          this.progress.delete(clip);
          this.fail(clip, err);
          this.prune();
          return undefined;
        },
      );
      this.loading.set(clip, job);
    }
    return job;
  }

  private fail(clip: Clip, err: Error): void {
    const byHand = this.choosing === clip;
    clip.failures = (clip.failures ?? 0) + 1;
    if (byHand || clip.failures >= BACKGROUND_TRIES) {
      clip.failed = true;
      this.updatePool();
    }
    // Don't wait forever for a clip that isn't ready: plan again (it may get its second try).
    if (this.rotation.planned === clip) {
      this.rotation.plan(this.shuffling);
      this.refreshPlan();
    }
    this.onError(clip, err, byHand);
  }

  /** Free the frames of every clip except the one on screen and the one planned next. */
  private prune(): void {
    const keep = this.rotation.keep();
    if (this.choosing) keep.add(this.choosing);
    for (const clip of this.clips.values()) {
      if (clip.frames && !keep.has(clip)) {
        disposeFrames(clip.frames);
        clip.frames = undefined;
      }
    }
  }

  /** After any change of plan: free what's not needed and start decoding what's next. */
  private refreshPlan(): void {
    this.prune();
    if (this.rotation.planned) this.decode(this.rotation.planned);
  }
}
