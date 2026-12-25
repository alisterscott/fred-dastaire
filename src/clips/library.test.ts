import { describe, expect, it } from 'vitest';
import { BACKGROUND_TRIES, ClipLibrary, clipFromEntry, timingOf, type Clip } from './library';
import type { FrameSet } from '../video/frames';
import { rng } from '../test/synth';

/** A fake decoder: resolves each clip when told to, and records disposals. */
function fakeDecoder() {
  const pending = new Map<string, { resolve: (f: FrameSet) => void; reject: (e: Error) => void; onProgress?: (f: number) => void }>();
  const closed: string[] = [];
  const decoder = (srcs: string[], onProgress?: (f: number) => void) =>
    new Promise<FrameSet>((resolve, reject) => pending.set(srcs[0], { resolve, reject, onProgress }));
  const frames = (id: string): FrameSet => ({
    frames: [{ close: () => closed.push(id) } as unknown as ImageBitmap],
    fps: 24,
    duration: 10,
    width: 480,
    height: 360,
    via: 'webcodecs',
  });
  return {
    decoder,
    closed,
    pendingIds: () => [...pending.keys()],
    /** Report decoding progress for `id`. */
    progress: (id: string, fraction: number) => pending.get(id)!.onProgress?.(fraction),
    async finish(id: string) {
      pending.get(id)!.resolve(frames(id));
      pending.delete(id);
      await flush();
    },
    /** Finish decoding `id` if it is still decoding (a recently shown clip may still be in memory). */
    async ready(id: string) {
      if (pending.has(id)) await this.finish(id);
    },
    async fail(id: string) {
      pending.get(id)!.reject(new Error(`cannot decode ${id}`));
      pending.delete(id);
      await flush();
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function clip(id: string, shuffle = true): Clip {
  return { id, title: id, srcs: [id], bpm: 120, firstBeat: 0, credit: '', shuffle };
}

function setup(ids = ['a', 'b', 'c', 'd']) {
  const fake = fakeDecoder();
  const lib = new ClipLibrary(fake.decoder, rng(4));
  const errors: string[] = [];
  const skipped: string[] = [];
  lib.onError = (c, _err, byHand) => (byHand ? errors : skipped).push(c.id);
  for (const id of ids) lib.add(clip(id));
  return { lib, fake, errors, skipped, get: (id: string) => lib.clips.get(id)! };
}

describe('ClipLibrary', () => {
  it('decodes a chosen clip and puts it on screen', async () => {
    const { lib, fake, get } = setup();
    const chosen = lib.choose(get('a'));
    await fake.finish('a');
    expect(await chosen).toBe(true);
    expect(lib.current).toBe(get('a'));
  });

  it("shows progress for a clip the shuffle was already decoding, from where it's got to", async () => {
    const { lib, fake, get } = setup();
    const first = lib.choose(get('a'));
    await fake.finish('a');
    await first;
    lib.setShuffling(true);
    const next = lib.planned!;
    fake.progress(next.id, 0.4); // decoding in the background
    const seen: number[] = [];
    const chosen = lib.choose(next, (f) => seen.push(f));
    fake.progress(next.id, 0.7);
    await fake.finish(next.id);
    expect(await chosen).toBe(true);
    expect(seen).toEqual([0.4, 0.7]);
  });

  it('reports progress only for the latest pick', async () => {
    const { lib, fake, get } = setup();
    const seenA: number[] = [];
    const seenB: number[] = [];
    const a = lib.choose(get('a'), (f) => seenA.push(f));
    const b = lib.choose(get('b'), (f) => seenB.push(f));
    fake.progress('a', 0.5); // superseded: mustn't show over b's progress
    fake.progress('b', 0.2);
    await fake.finish('a');
    await fake.finish('b');
    expect([await a, await b]).toEqual([false, true]);
    expect(seenA).toEqual([0]);
    expect(seenB).toEqual([0, 0.2]);
  });

  it('frees the previous clip when another is chosen (not shuffling)', async () => {
    const { lib, fake, get } = setup();
    const first = lib.choose(get('a'));
    await fake.finish('a');
    await first;
    const second = lib.choose(get('b'));
    await fake.finish('b');
    await second;
    expect(lib.decoded().map((c) => c.id)).toEqual(['b']);
    expect(fake.closed).toEqual(['a']);
  });

  it('uses only the latest pick when picks overlap, freeing the other', async () => {
    const { lib, fake, get } = setup();
    const first = lib.choose(get('a'));
    const second = lib.choose(get('b'));
    await fake.finish('a');
    await fake.finish('b');
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    expect(lib.current).toBe(get('b'));
    expect(lib.decoded().map((c) => c.id)).toEqual(['b']);
  });

  it('decodes the next clip in the background while shuffling, keeping at most two', async () => {
    const { lib, fake, get } = setup();
    const chosen = lib.choose(get('a'));
    await fake.finish('a');
    await chosen;
    lib.setShuffling(true);
    for (let i = 0; i < 30; i++) {
      const planned = lib.planned!;
      // Only the planned clip is ever being decoded (unless it's still in memory).
      expect(fake.pendingIds().filter((id) => id !== planned.id)).toEqual([]);
      await fake.ready(planned.id);
      expect(lib.advance()).toBe(planned);
      expect(lib.decoded().length).toBeLessThanOrEqual(2);
    }
  });

  it('keeps dancing the current clip if the next is not ready yet', async () => {
    const { lib, fake, get } = setup();
    const chosen = lib.choose(get('a'));
    await fake.finish('a');
    await chosen;
    lib.setShuffling(true);
    expect(lib.advance()).toBeNull();
    expect(lib.current).toBe(get('a'));
  });

  it('skips a clip that keeps failing to decode instead of stalling the shuffle', async () => {
    // Regression: a planned clip that never decoded stopped shuffle for good.
    const { lib, fake, errors, skipped, get } = setup();
    const chosen = lib.choose(get('a'));
    await fake.finish('a');
    await chosen;
    lib.setShuffling(true);
    const bad = lib.planned!;
    // Every attempt to decode the bad clip fails; the others work.
    for (let i = 0; i < 40 && (bad.failures ?? 0) < BACKGROUND_TRIES; i++) {
      const planned = lib.planned!;
      if (planned === bad) {
        await fake.fail(bad.id);
        expect(lib.planned).not.toBeNull(); // it moves on rather than waiting
      } else {
        await fake.ready(planned.id);
        expect(lib.advance()).toBe(planned);
      }
    }
    expect(bad.failures).toBe(BACKGROUND_TRIES);
    expect(bad.failed).toBe(true);
    expect(skipped).toEqual([bad.id, bad.id]);
    expect(errors).toEqual([]); // background failures aren't shown over the dancing
    // Once given up on, it is never planned again.
    for (let i = 0; i < 20; i++) {
      expect(lib.planned).not.toBe(bad);
      await fake.ready(lib.planned!.id);
      expect(lib.advance()).not.toBeNull();
    }
  });

  it('gives a clip that failed once in the background a second try', async () => {
    const { lib, fake, get } = setup(['a', 'b']);
    const chosen = lib.choose(get('a'));
    await fake.finish('a');
    await chosen;
    lib.setShuffling(true);
    expect(lib.planned).toBe(get('b')); // the only other clip
    await fake.fail('b');
    expect(get('b').failed).toBeFalsy();
    expect(lib.planned).toBe(get('b')); // tried again
    await fake.finish('b');
    expect(lib.advance()).toBe(get('b'));
    expect(get('b').failures).toBe(0);
  });

  it('reports a chosen clip that fails, keeping the current one', async () => {
    const { lib, fake, errors, get } = setup();
    const first = lib.choose(get('a'));
    await fake.finish('a');
    await first;
    const second = lib.choose(get('b'));
    await fake.fail('b');
    expect(await second).toBe(false);
    expect(lib.current).toBe(get('a'));
    expect(errors).toEqual(['b']);
  });

  it('lets a failed clip back into the shuffle if a retry works', async () => {
    const { lib, fake, get } = setup(['a', 'b']);
    const first = lib.choose(get('b'));
    await fake.fail('b');
    await first;
    expect(get('b').failed).toBe(true);
    const retry = lib.choose(get('b'));
    await fake.finish('b');
    expect(await retry).toBe(true);
    expect(get('b').failed).toBe(false);
  });

  it('leaves clips marked shuffle: false out of the shuffle', async () => {
    const { lib, fake, get } = setup(['a', 'b']);
    lib.add(clip('metronome', false));
    const chosen = lib.choose(get('metronome'));
    await fake.finish('metronome');
    await chosen;
    lib.setShuffling(true);
    for (let i = 0; i < 10; i++) {
      expect(lib.planned!.id).not.toBe('metronome');
      await fake.ready(lib.planned!.id);
      expect(lib.advance()).not.toBeNull();
    }
  });

  it('frees the planned clip when shuffle is turned off', async () => {
    const { lib, fake, get } = setup();
    const chosen = lib.choose(get('a'));
    await fake.finish('a');
    await chosen;
    lib.setShuffling(true);
    await fake.finish(lib.planned!.id);
    expect(lib.decoded().length).toBe(2);
    lib.setShuffling(false);
    expect(lib.decoded().map((c) => c.id)).toEqual(['a']);
  });

  it('counts decoded memory', async () => {
    const { lib, fake, get } = setup();
    const chosen = lib.choose(get('a'));
    await fake.finish('a');
    await chosen;
    expect(lib.decodedBytes()).toBe(480 * 360 * 4);
  });
});

describe('clipFromEntry', () => {
  it('resolves sources against the page and applies defaults', () => {
    const c = clipFromEntry({ id: 'x', title: 'X', src: 'clips/x.webm', bpm: 100, firstBeat: 0.2 }, 'https://example.org/app/');
    expect(c.srcs).toEqual(['https://example.org/app/clips/x.webm']);
    expect(c.shuffle).toBe(true);
    expect(c.credit).toBe('');
  });
});

describe('timingOf', () => {
  it('uses the decoded duration', () => {
    const c = clip('a');
    expect(timingOf(c).duration).toBe(1);
    c.frames = { frames: [], fps: 24, duration: 8, width: 1, height: 1, via: 'webcodecs' };
    expect(timingOf(c)).toEqual({ duration: 8, bpm: 120, firstBeat: 0 });
  });
});

describe('clips that match the energy', () => {
  /** Clips a-d rated 10, 20, 80, 90: a and b are the calm half, c and d the lively half. */
  function rated() {
    const s = setup();
    for (const [id, energy] of Object.entries({ a: 10, b: 20, c: 80, d: 90 })) s.get(id).energy = energy;
    return s;
  }

  it('plans clips that suit the music', async () => {
    const { lib, fake } = rated();
    lib.setEnergy('calm', false);
    lib.choose(lib.clips.get('c')!);
    await fake.finish('c');
    lib.setShuffling(true);
    for (let i = 0; i < 10; i++) {
      expect(['a', 'b']).toContain(lib.planned!.id);
      await fake.ready(lib.planned!.id);
      lib.advance();
    }
  });

  it("swaps a planned clip that doesn't suit when there's time, freeing its frames", async () => {
    const { lib, fake } = rated();
    lib.setEnergy('lively', false);
    lib.choose(lib.clips.get('a')!);
    await fake.finish('a');
    lib.setShuffling(true);
    const before = lib.planned!.id;
    expect(['c', 'd']).toContain(before);
    await fake.finish(before);

    lib.setEnergy('calm', true); // the music went quiet early in the segment
    expect(lib.planned!.id).toBe('b'); // (a is on screen)
    expect(fake.pendingIds()).toContain('b');
    expect(fake.closed).toContain(before);
    expect(lib.decoded().map((c) => c.id)).toEqual(['a']);
  });

  it("keeps the plan when there isn't time to decode another, or it already suits", async () => {
    const { lib, fake } = rated();
    lib.setEnergy('lively', false);
    lib.choose(lib.clips.get('a')!);
    await fake.finish('a');
    lib.setShuffling(true);
    const planned = lib.planned!.id;
    lib.setEnergy('calm', false);
    expect(lib.planned!.id).toBe(planned);
    lib.setEnergy(null, true); // any clip: the plan suits
    expect(lib.planned!.id).toBe(planned);
    // ...but the next plan follows the music.
    lib.setEnergy('calm', false);
    await fake.finish(planned);
    lib.advance();
    expect(lib.planned!.id).toBe('b');
  });
});

describe('nextReady', () => {
  it('says whether the planned clip has decoded', async () => {
    const { lib, fake } = setup();
    lib.choose(lib.clips.get('a')!);
    await fake.finish('a');
    expect(lib.nextReady).toBe(false); // not shuffling: nothing planned
    lib.setShuffling(true);
    expect(lib.nextReady).toBe(false);
    await fake.finish(lib.planned!.id);
    expect(lib.nextReady).toBe(true);
  });
});
