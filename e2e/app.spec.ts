import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { FredDebug, FredState } from '../src/main';

// ---------- helpers ----------

/** The app's state, from the snapshot hook in src/main.ts. */
const fred = (page: Page): Promise<FredState> =>
  page.evaluate(() => (window as unknown as { fred: { snapshot(): FredState } }).fred.snapshot());

/** Greyscale thumbnails of frames of the clip on screen. */
const thumbnails = (page: Page, indexes: number[]): Promise<number[][]> =>
  page.evaluate((i) => (window as unknown as { fred: FredDebug }).fred.thumbnails(i), indexes);

/** Average difference between two thumbnails, 0 to 255. */
const difference = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;

/** Whether this browser can decode our H.264 clips with WebCodecs. */
const hasWebCodecs = (page: Page) =>
  page.evaluate(async () =>
    typeof VideoDecoder !== 'undefined' &&
    !!(await VideoDecoder.isConfigSupported({ codec: 'avc1.64001e', codedWidth: 640, codedHeight: 476 })).supported,
  );

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

/** Open the page on the small, fast metronome test clip and wait for it to decode. */
async function openWithMetronome(page: Page) {
  await page.goto('/?clip=metronome');
  await expect.poll(async () => (await fred(page)).frameCount, { timeout: 15_000 }).toBeGreaterThan(100);
}

/** Ids of the clips that take part in shuffle, from the clip list. */
const shuffleClipIds = (page: Page): Promise<string[]> =>
  page.evaluate(async () => {
    const list: { id: string; shuffle?: boolean }[] = await (await fetch('clips/clips.json')).json();
    return list.filter((c) => c.shuffle !== false).map((c) => c.id);
  });

// ---------- loading ----------

test('loads the page and decodes the default clip', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openWithMetronome(page);
  await expect(page.getByRole('heading', { name: "Fred D'Astaire" })).toBeVisible();
  expect((await fred(page)).frameCount).toBe(192); // 8 s at 24 fps
  await expect(page.locator('#loading')).toBeHidden();
  expect(errors).toEqual([]);
});

test('without music the dancer stands still', async ({ page }) => {
  await openWithMetronome(page);
  const before = await fred(page);
  await page.waitForTimeout(1000);
  expect((await fred(page)).clipTime).toBe(before.clipTime);
  await expect(page.locator('#bpm')).toHaveText('--');
  await expect(page.locator('#status')).toHaveText(/Demo track, or choose a music source/);
});

test('an idle page does no redrawing: no canvas draws or readout updates', async ({ page }) => {
  // Regression: every frame redrew the same picture and rewrote the readouts,
  // wasting battery while nothing was moving.
  await page.addInitScript(() => {
    const w = window as unknown as { draws: number };
    w.draws = 0;
    const original = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: Parameters<typeof original>) {
      w.draws++;
      return original.apply(this, args);
    } as typeof original;
  });
  await openWithMetronome(page);
  await page.waitForTimeout(300); // let the first frame draw
  const counts = await page.evaluate(async () => {
    const w = window as unknown as { draws: number };
    let mutations = 0;
    const observer = new MutationObserver((records) => (mutations += records.length));
    for (const id of ['bpm', 'speed', 'level', 'status']) {
      observer.observe(document.getElementById(id)!, { childList: true, characterData: true, subtree: true, attributes: true });
    }
    const before = w.draws;
    await new Promise((r) => setTimeout(r, 1000));
    observer.disconnect();
    return { draws: w.draws - before, mutations };
  });
  expect(counts).toEqual({ draws: 0, mutations: 0 });
});

test('decodes with WebCodecs where the browser can: no <video> element needed (iPhone restrictions)', async ({ page }) => {
  await openWithMetronome(page);
  test.skip(!(await hasWebCodecs(page)), "this browser's WebCodecs can't decode H.264");
  expect((await fred(page)).decodedVia).toBe('webcodecs');
});

test('WebCodecs and <video> decoding give the same frames, in the same order', async ({ page }) => {
  test.setTimeout(60_000);
  const frames = [0, 1, 2, 3, 7, 13, 50, 121, 200, 237, 238, 239];
  await page.goto('/?clip=duet');
  test.skip(!(await hasWebCodecs(page)), "this browser's WebCodecs can't decode H.264");
  await expect.poll(async () => (await fred(page)).frameCount, { timeout: 30_000 }).toBe(240);
  expect((await fred(page)).decodedVia).toBe('webcodecs');
  const viaWebCodecs = await thumbnails(page, frames);

  await page.addInitScript(() => delete (window as { VideoDecoder?: unknown }).VideoDecoder);
  await page.reload();
  await expect.poll(async () => (await fred(page)).frameCount, { timeout: 30_000 }).toBe(240);
  expect((await fred(page)).decodedVia).toBe('video');
  const viaVideo = await thumbnails(page, frames);

  // The clips use B-frames, so the decoder holds back up to two frames (has_b_frames=2), and seeking a <video>
  // to one of the last two frames can show the frame before (on GitHub's Linux runners, 238 for 239 and 237
  // for 238). Allow that for those two, and only that.
  const lastTwo = frames.length - 2;
  for (let i = 0; i < frames.length; i++) {
    const same = difference(viaWebCodecs[i], viaVideo[i]);
    // Same frame: nearly identical (scaling may differ a little).
    if (i < lastTwo) expect(same, `frame ${frames[i]}`).toBeLessThan(4);
    else expect(Math.min(same, difference(viaWebCodecs[i - 1], viaVideo[i])), `frame ${frames[i]} (or the one before)`).toBeLessThan(4);
  }
  // And frames a few apart really do differ, so the comparison means something.
  expect(difference(viaWebCodecs[4], viaVideo[6])).toBeGreaterThan(8);
});

test('falls back to decoding with a <video> element where there is no WebCodecs', async ({ page }) => {
  await page.addInitScript(() => delete (window as { VideoDecoder?: unknown }).VideoDecoder);
  await openWithMetronome(page);
  expect((await fred(page)).decodedVia).toBe('video');
});

test('falls back to the next format when a clip will not open', async ({ page }) => {
  // Make the MP4 (listed first) fail, as it does in browsers without H.264, so the WebM is used.
  await page.route('**/metronome.mp4', (route) => route.fulfill({ status: 200, contentType: 'video/mp4', body: 'not a video' }));
  await openWithMetronome(page);
});

test('by default it starts on the duet and shuffles the Fred clips every 8 bars', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#clip')).toHaveValue('duet');
  await expect(page.locator('#shuffle')).toBeChecked();
  await expect(page.locator('#shuffle-bars')).toHaveValue('8');
  await expect.poll(async () => (await fred(page)).frameCount, { timeout: 30_000 }).toBeGreaterThanOrEqual(239); // ~10 s at 24 fps
  await expect(page.locator('#credit')).toContainText('Second Chorus');
  // Once the duet is up, the next clip is planned (and decoding) from the Fred clips only.
  const pool = await shuffleClipIds(page);
  await expect.poll(async () => (await fred(page)).planned, { timeout: 30_000 }).not.toBeNull();
  const { planned } = await fred(page);
  expect(pool).toContain(planned);
  expect(planned).not.toBe('duet');
  // The test clip is kept out of the way, under its own heading at the bottom of the menu.
  await expect(page.locator('#clip > option').first()).toHaveText('Astaire & Goddard: swing duet');
  await expect(page.locator('#clip > optgroup')).toHaveCount(1);
  await expect(page.locator('#clip > optgroup')).toHaveAttribute('label', 'Test');
  await expect(page.locator('#clip > optgroup > option')).toHaveText(['Metronome']);
  await expect(page.locator('#clip > :last-child')).toHaveAttribute('label', 'Test');
});

test('a link to a clip shows that clip, with shuffle off', async ({ page }) => {
  await page.goto('/?clip=solo');
  await expect(page.locator('#clip')).toHaveValue('solo');
  await expect(page.locator('#shuffle')).not.toBeChecked();
  await expect.poll(async () => (await fred(page)).clip, { timeout: 30_000 }).toBe('solo');
  expect((await fred(page)).planned).toBeNull();
});

test('your own video is listed with the dance clips, above the Test heading', async ({ page }) => {
  await openWithMetronome(page);
  await page.locator('#clip-file').setInputFiles('public/clips/metronome.mp4');
  await expect(page.locator('#clip')).toHaveValue('custom-1');
  await expect(page.locator('#clip > optgroup').locator('xpath=preceding-sibling::option[1]')).toHaveText('metronome.mp4');
  await expect.poll(async () => (await fred(page)).clip, { timeout: 30_000 }).toBe('custom-1');
});

test('clips can be picked from the menu', async ({ page }) => {
  await openWithMetronome(page);
  await page.locator('#clip').selectOption('duet');
  // The credit changes once the clip has decoded, which takes a few seconds on CI.
  await expect(page.locator('#credit')).toContainText('Second Chorus', { timeout: 30_000 });
  await page.locator('#clip').selectOption('solo');
  await expect.poll(async () => (await fred(page)).timing?.bpm, { timeout: 30_000 }).toBe(119.6);
});

test('a clip that will not load is reported, and the menu stays on the clip still showing', async ({ page }) => {
  await openWithMetronome(page);
  await page.route('**/clips/astaire-solo.*', (route) => route.fulfill({ status: 404 }));
  await page.locator('#clip').selectOption('solo');
  await expect(page.locator('#status')).toHaveText(/Couldn't load "Astaire: solo.*HTTP 404/, { timeout: 20_000 });
  await expect(page.locator('#clip')).toHaveValue('metronome');
  expect((await fred(page)).clip).toBe('metronome');
});

test('every clip is black and white, for a consistent look', async ({ page }) => {
  await page.goto('/?clip=metronome');
  const results = await page.evaluate(async () => {
    const list: { id: string; src: string | string[]; shuffle?: boolean }[] = await (await fetch('clips/clips.json')).json();
    const out: { id: string; maxChroma: number }[] = [];
    for (const clip of list.filter((c) => c.shuffle !== false)) {
      const video = document.createElement('video');
      video.muted = true;
      video.src = Array.isArray(clip.src) ? clip.src[0] : clip.src;
      await new Promise((r) => video.addEventListener('loadeddata', r, { once: true }));
      video.currentTime = video.duration / 2;
      await new Promise((r) => video.addEventListener('seeked', r, { once: true }));
      const c = document.createElement('canvas');
      c.width = 160;
      c.height = 120;
      const g = c.getContext('2d')!;
      g.drawImage(video, 0, 0, c.width, c.height);
      const px = g.getImageData(0, 0, c.width, c.height).data;
      // Largest difference between colour channels in any pixel: 0 for pure grey.
      let maxChroma = 0;
      for (let i = 0; i < px.length; i += 4) {
        maxChroma = Math.max(maxChroma, Math.abs(px[i] - px[i + 1]), Math.abs(px[i + 1] - px[i + 2]), Math.abs(px[i] - px[i + 2]));
      }
      out.push({ id: clip.id, maxChroma });
    }
    return out;
  });
  expect(results.length).toBeGreaterThanOrEqual(8);
  // A little allowance for video compression; colour footage scores far higher.
  for (const r of results) expect(r.maxChroma, r.id).toBeLessThan(12);
});

// ---------- following the music ----------

test('locks on to 120 BPM from the microphone and dances', async ({ page }) => {
  await openWithMetronome(page);
  await page.getByRole('button', { name: 'Microphone' }).click();

  await expect.poll(async () => (await fred(page)).source).toBe('mic');
  await expect.poll(async () => (await fred(page)).bpm, { timeout: 20_000 }).toBeGreaterThan(117);
  expect((await fred(page)).bpm).toBeLessThan(123);
  await expect(page.locator('#bpm')).toHaveText(/^1(19|20|21)\.\d$/);
  // Clip tempo is also 120, so speed should read ~1.00×.
  await expect(page.locator('#speed')).toHaveText(/^(0\.9[89]|1\.0[012])×$/);

  // The clip is being scrubbed: once the phase has settled after lock-on, beats
  // advance at ~2 per second of *audio* time (measured on the page's own clock,
  // so a busy test machine doesn't skew it) and the frame on screen changes.
  await page.waitForTimeout(3000);
  const a = await fred(page);
  await page.waitForTimeout(3000);
  const b = await fred(page);
  const beatsPerSecond = (b.beat - a.beat) / (b.beatTime - a.beatTime);
  expect(beatsPerSecond).toBeGreaterThan(1.85);
  expect(beatsPerSecond).toBeLessThan(2.15);
  expect(b.frame).not.toBe(a.frame);

  // Gaps between drum hits must not be mistaken for silence.
  for (let i = 0; i < 5; i++) {
    await page.waitForTimeout(300);
    const s = await fred(page);
    expect(s.confidence).toBeGreaterThan(0.1);
    expect(s.drive).toBeGreaterThan(0.9);
  }
  await expect(page.locator('#level')).not.toHaveJSProperty('value', 0);
});

test('follows an audio file at 100 BPM', async ({ page }) => {
  await openWithMetronome(page);
  await page.locator('#src-file').setInputFiles(fixture('click-100.wav'));
  await expect.poll(async () => (await fred(page)).source).toBe('file');
  await expect.poll(async () => (await fred(page)).bpm, { timeout: 20_000 }).toBeGreaterThan(97);
  expect((await fred(page)).bpm).toBeLessThan(103);
  await expect(page.locator('#speed')).toHaveText(/^0\.8[2-4]×$/);
});

test('Auto style rocks in a quiet passage and dances through when the music is loud, changing on bar lines', async ({ page }) => {
  test.setTimeout(60_000);
  await openWithMetronome(page);
  await expect(page.getByLabel('Style')).toHaveValue('auto');
  // 120 BPM: loud for 8 s, quiet from 8 s to 18 s, loud again to 40 s.
  await page.locator('#src-file').setInputFiles(fixture('click-120-quiet-middle.wav'));
  await expect.poll(async () => (await fred(page)).mediaTime ?? 0, { timeout: 10_000 }).toBeGreaterThan(6);
  expect((await fred(page)).mode).toBe('pingpong'); // loud: dancing straight through
  await expect.poll(async () => (await fred(page)).mode, { timeout: 15_000, intervals: [500] }).toBe('rock');
  expect((await fred(page)).mediaTime).toBeGreaterThan(8); // not before the quiet part
  await expect.poll(async () => (await fred(page)).mode, { timeout: 15_000, intervals: [500] }).toBe('pingpong');
  expect((await fred(page)).mediaTime).toBeGreaterThan(18); // not before the music is loud again
  const { styleChanges } = await fred(page);
  expect(styleChanges.map((c) => c.mode)).toEqual(['rock', 'pingpong']);
  for (const c of styleChanges) expect(c.beat % 4).toBe(0); // on bar lines
});

test("beats land on the music's beats, not just at the right speed", async ({ page }) => {
  await openWithMetronome(page);
  // The 100 BPM file has a kick exactly at 0 s, 0.6 s, 1.2 s, ...
  await page.locator('#src-file').setInputFiles(fixture('click-100.wav'));
  await expect.poll(async () => (await fred(page)).bpm, { timeout: 20_000 }).toBeGreaterThan(97);
  await page.waitForTimeout(3000); // let the phase settle

  const errors: number[] = [];
  for (let i = 0; i < 10; i++) {
    const { phase, mediaTime } = await fred(page);
    const truth = ((mediaTime! * 100) / 60) % 1;
    let err = phase - truth;
    err -= Math.round(err); // wrap to [-0.5, 0.5)
    errors.push(err);
    await page.waitForTimeout(170);
  }
  const mean = errors.reduce((x, y) => x + y, 0) / errors.length;
  console.log('phase errors (beats):', errors.map((e) => e.toFixed(3)).join(' '), 'mean', mean.toFixed(3));
  expect(Math.abs(mean)).toBeLessThan(0.1); // within a tenth of a beat (60 ms at 100 BPM)
});

test('an audio file that cannot play is reported clearly', async ({ page }) => {
  await openWithMetronome(page);
  await page.locator('#src-file').setInputFiles({ name: 'broken.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('not audio') });
  await expect(page.locator('#status')).toHaveText(/broken\.mp3/, { timeout: 10_000 });
  expect((await fred(page)).source).toBeNull();
});

test('stop button disconnects the music and the dancer eases to a halt', async ({ page }) => {
  await openWithMetronome(page);
  await page.getByRole('button', { name: 'Microphone' }).click();
  await expect.poll(async () => (await fred(page)).drive, { timeout: 20_000 }).toBeGreaterThan(0.9);
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect.poll(async () => (await fred(page)).drive, { timeout: 10_000 }).toBe(0);
  await expect(page.locator('#bpm')).toHaveText('--');
});

test('notices when the music source stops by itself (e.g. "Stop sharing")', async ({ page }) => {
  // Keep hold of the microphone track so the test can end it, as the browser does
  // when sharing stops or a device is unplugged.
  await page.addInitScript(() => {
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      const stream = await original(c);
      (window as unknown as { testTrack: MediaStreamTrack }).testTrack = stream.getAudioTracks()[0];
      return stream;
    };
  });
  await openWithMetronome(page);
  await page.getByRole('button', { name: 'Microphone' }).click();
  await expect.poll(async () => (await fred(page)).source).toBe('mic');
  await page.evaluate(() => (window as unknown as { testTrack: MediaStreamTrack }).testTrack.dispatchEvent(new Event('ended')));
  await expect(page.locator('#status')).toHaveText('The music source stopped.');
  await expect(page.locator('#source-label')).toHaveText('No music connected.');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeDisabled();
  expect((await fred(page)).source).toBeNull();
});

// ---------- shuffle ----------

test('shuffle cuts between clips on bar lines, keeping only two decoded at a time', async ({ page }) => {
  test.setTimeout(90_000);
  await openWithMetronome(page);
  const pool = await shuffleClipIds(page);
  expect(pool.length).toBeGreaterThanOrEqual(4);

  await page.locator('#shuffle-bars').selectOption('2'); // 2 bars = 8 beats = 4 s at 120 BPM
  await page.locator('#shuffle').check();
  await page.getByRole('button', { name: 'Microphone' }).click();

  // Sample memory use while it shuffles: never more than the current and next clip.
  let maxDecoded = 0;
  let maxMB = 0;
  await expect
    .poll(
      async () => {
        const s = await fred(page);
        maxDecoded = Math.max(maxDecoded, s.decoded.length);
        maxMB = Math.max(maxMB, s.decodedMB);
        return s.switches.length;
      },
      { timeout: 60_000, intervals: [250] },
    )
    .toBeGreaterThanOrEqual(4);
  expect(maxDecoded).toBeLessThanOrEqual(2);
  expect(maxMB).toBeLessThan(400);

  const { switches, clip } = await fred(page);
  for (const s of switches) expect(s.beat % 8).toBe(0); // on the 2-bar grid
  for (let i = 1; i < switches.length; i++) expect(switches[i].id).not.toBe(switches[i - 1].id); // never repeats
  for (const s of switches) expect(pool).toContain(s.id); // the test clip is left out
  expect(clip).not.toBe('metronome');
  await expect(page.locator('#clip')).toHaveValue(clip!);
});

// ---------- controls ----------

test('full screen hides the controls and fills the window with the dance', async ({ page }) => {
  await openWithMetronome(page);
  const body = page.locator('body');

  await page.getByRole('button', { name: 'Full screen' }).click();
  await expect(body).toHaveClass(/immersive/);
  for (const sel of ['header', '.readout', '.controls', 'footer']) await expect(page.locator(sel)).toBeHidden();
  await expect(page.locator('.exit-hint')).toBeVisible();
  const box = (await page.locator('#screen').boundingBox())!;
  const view = page.viewportSize()!;
  expect(box.width).toBeGreaterThanOrEqual(view.width - 1);
  expect(box.height).toBeGreaterThanOrEqual(view.height - 1);

  await page.keyboard.press('Escape');
  await expect(body).not.toHaveClass(/immersive/);
  await expect(page.locator('.controls')).toBeVisible();

  // Keyboard shortcut in, double-click out.
  await page.keyboard.press('f');
  await expect(body).toHaveClass(/immersive/);
  await page.locator('#stage').dblclick();
  await expect(body).not.toHaveClass(/immersive/);
});

test.describe('on a phone held upright', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 });

  /** The picture on a canvas, as a tiny 12 × 24 greyscale image (0..255 each). */
  const shrink = (page: Page, id: string) =>
    page.evaluate((id) => {
      const small = document.createElement('canvas');
      small.width = 12;
      small.height = 24;
      const g = small.getContext('2d')!;
      g.drawImage(document.getElementById(id) as HTMLCanvasElement, 0, 0, 12, 24);
      const { data } = g.getImageData(0, 0, 12, 24);
      return Array.from({ length: 12 * 24 }, (_, i) => (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3);
    }, id);

  test('full screen draws the dancer at the screen\'s resolution, sharper than stretching the film', async ({ page }) => {
    await page.goto('/?clip=duet');
    await expect.poll(async () => (await fred(page)).frameCount, { timeout: 30_000 }).toBeGreaterThan(0);
    await page.evaluate(() => document.getElementById('fullscreen')!.click());
    await expect(page.locator('body')).toHaveClass(/immersive/);

    // A slice of the film the shape of the screen, drawn at twice the screen's CSS pixels.
    await expect.poll(async () => (await fred(page)).upscaled?.height ?? 0).toBeGreaterThan(1680);
    const s = await fred(page);
    expect(s.canvas.height).toBeLessThan(500); // (film pixels)
    expect(s.upscaled!.width / s.upscaled!.height).toBeCloseTo(s.canvas.width / s.canvas.height, 2);
    await expect(page.locator('#upscaled')).toBeVisible();
    await expect(page.locator('#screen')).toHaveCSS('opacity', '0');

    // The same picture, the right way up, with detail in it.
    const film = await shrink(page, 'screen');
    const shown = await shrink(page, 'upscaled');
    expect(difference(film, shown)).toBeLessThan(6);
    const mean = shown.reduce((a, v) => a + v, 0) / shown.length;
    expect(Math.sqrt(shown.reduce((a, v) => a + (v - mean) ** 2, 0) / shown.length)).toBeGreaterThan(10);

    // Back in the page, the browser stretches it again: it's enlarged too little there to be worth the work.
    await page.keyboard.press('Escape');
    await expect(page.locator('body')).not.toHaveClass(/immersive/);
    await expect.poll(async () => (await fred(page)).upscaled).toBeNull();
    await expect(page.locator('#screen')).toHaveCSS('opacity', '1');
  });

  test("without WebGL, the browser stretches the film as before", async ({ page }) => {
    await page.addInitScript(() => {
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
        return type === 'webgl' ? null : (getContext as (...a: unknown[]) => unknown).call(this, type, ...rest);
      } as typeof getContext;
    });
    await page.goto('/?clip=duet');
    await expect.poll(async () => (await fred(page)).frameCount, { timeout: 30_000 }).toBeGreaterThan(0);
    await page.evaluate(() => document.getElementById('fullscreen')!.click());
    await expect(page.locator('body')).toHaveClass(/immersive/);
    expect((await fred(page)).upscaled).toBeNull();
    await expect(page.locator('#upscaled')).toBeHidden();
    await expect(page.locator('#screen')).toHaveCSS('opacity', '1');
  });
});

test('in full screen, clips decode at their full size for a sharper picture', async ({ page }) => {
  await page.goto('/?clip=duet');
  await expect.poll(async () => (await fred(page)).frameCount, { timeout: 30_000 }).toBeGreaterThan(0);
  expect((await fred(page)).frameSize?.width).toBe(480);
  await page.keyboard.press('f');
  await expect(page.locator('body')).toHaveClass(/immersive/);
  // From the next clip on.
  await page.evaluate(() => {
    const select = document.getElementById('clip') as HTMLSelectElement;
    select.value = 'solo';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect.poll(async () => (await fred(page)).clip, { timeout: 30_000 }).toBe('solo');
  await expect.poll(async () => (await fred(page)).frameCount, { timeout: 30_000 }).toBeGreaterThan(0);
  expect((await fred(page)).frameSize?.width).toBe(640);
});

test('the F shortcut does not fire while typing in a field', async ({ page }) => {
  await page.goto('/?clip=metronome');
  await page.locator('#clip-bpm').focus();
  await page.keyboard.press('f');
  await expect(page.locator('body')).not.toHaveClass(/immersive/);
});

test("in a browser that can't share tab audio, the button is disabled and says why", async ({ page }) => {
  await page.addInitScript(() => {
    // @ts-expect-error: removing it, as some browsers don't have it
    delete MediaDevices.prototype.getDisplayMedia;
  });
  await page.goto('/?clip=metronome');
  await expect(page.getByRole('button', { name: 'Tab / system audio' })).toBeDisabled();
  await expect(page.locator('#tab-hint')).toBeVisible();
});

/** Pretend to be a touch screen with no mouse or trackpad, as on an iPhone (whose Safari does have getDisplayMedia). */
const pretendTouchOnly = (page: Page) =>
  page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q: string) =>
      q === '(any-pointer: fine)' ? ({ ...real(q), matches: false, media: q } as MediaQueryList) : real(q);
  });

test("on a phone (touch only), where tab audio can't be shared even if the browser claims it can, the button is disabled", async ({ page }) => {
  await pretendTouchOnly(page);
  await page.goto('/?clip=metronome');
  const tab = page.getByRole('button', { name: 'Tab / system audio' });
  await expect(tab).toBeDisabled();
  await expect(tab).toHaveAccessibleDescription(/can't share tab audio/);
  await expect(page.locator('#tab-hint')).toBeVisible();
});

test('tab audio is offered where the browser can share it', async ({ page }) => {
  await page.goto('/?clip=metronome');
  await expect(page.getByRole('button', { name: 'Tab / system audio' })).toBeEnabled();
  await expect(page.locator('#tab-hint')).toBeHidden();
});

// ---------- recording ----------

test('records the dancing and the music to a video file, which downloads when you stop', async ({ page }) => {
  await openWithMetronome(page);
  await page.getByRole('button', { name: 'Demo track' }).click();
  const record = page.getByRole('button', { name: 'Record' });
  await record.click();
  await expect(record).toHaveText(/Stop recording 0:0\d/);
  await expect(record).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await fred(page)).recording, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);

  const downloading = page.waitForEvent('download');
  await record.click();
  const file = await downloading;
  expect(file.suggestedFilename()).toMatch(/^fred-dastaire-\d{4}-\d\d-\d\d-\d{4}\.mp4$/);
  await expect(record).toHaveText('Record');
  expect((await fred(page)).recording).toBeNull();

  // An MP4 with a picture and a sound track.
  const bytes = await readFile(await file.path());
  expect(bytes.length).toBeGreaterThan(20_000);
  expect(bytes.subarray(4, 8).toString('latin1')).toBe('ftyp');
  expect(bytes.includes('vide'), 'a video track').toBe(true);
  expect(bytes.includes('soun'), 'a sound track').toBe(true);
});

test("the recording's music is held back to match a sync offset that holds the dancer back for slow speakers", async ({ page }) => {
  await openWithMetronome(page);
  await page.locator('#offset').fill('-200');
  await page.getByRole('button', { name: 'Record' }).click();
  await expect.poll(async () => (await fred(page)).recordingDelay).toBeCloseTo(0.2);
  await page.locator('#offset').fill('-100'); // changed while recording
  await expect.poll(async () => (await fred(page)).recordingDelay).toBeCloseTo(0.1);
  await page.locator('#offset').fill('50'); // ahead: nothing to hold back
  await expect.poll(async () => (await fred(page)).recordingDelay).toBe(0);
});

test('recording is offered on a computer, but not on a phone or tablet', async ({ page }) => {
  await page.goto('/?clip=metronome');
  await expect(page.getByRole('button', { name: 'Record' })).toBeVisible();
  await pretendTouchOnly(page);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Share link' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Record' })).toBeHidden();
});

test('says so if the list of clips cannot be loaded', async ({ page }) => {
  await page.route('**/clips/clips.json', (route) => route.fulfill({ status: 500 }));
  await page.goto('/');
  await expect(page.locator('#status')).toHaveText(/Couldn't load the list of clips \(HTTP 500\)/);
});

test('keeps the screen awake while music is connected, so a phone does not sleep mid-dance', async ({ page }) => {
  await page.addInitScript(() => {
    const calls: string[] = [];
    (window as unknown as { wakeCalls: string[] }).wakeCalls = calls;
    Object.defineProperty(navigator, 'wakeLock', {
      value: {
        request: async () => {
          calls.push('request');
          const sentinel = new EventTarget() as EventTarget & { release(): Promise<void> };
          sentinel.release = async () => {
            calls.push('release');
          };
          return sentinel;
        },
      },
    });
  });
  await openWithMetronome(page);
  const calls = () => page.evaluate(() => (window as unknown as { wakeCalls: string[] }).wakeCalls);
  expect(await calls()).toEqual([]); // not before there is music
  await page.locator('#src-file').setInputFiles(fixture('click-120.wav'));
  await expect.poll(calls).toEqual(['request']);
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect.poll(calls).toEqual(['request', 'release']);
});

test('shows which version is running, matching the deployed version.json', async ({ page }) => {
  await page.goto('/?clip=metronome');
  const live = await page.evaluate(async () => (await fetch('version.json')).json());
  expect(live.version).toMatch(/^[0-9a-f]{7,}$|^dev$/);
  await expect(page.locator('#version')).toContainText(`Version ${live.version} (${live.date})`);
  await expect(page.getByRole('button', { name: /new version/ })).toBeHidden();
});

test('offers a reload when a newer version has been deployed', async ({ page }) => {
  await page.route('**/version.json', (route) => route.fulfill({ json: { version: 'abc1234', date: '2099-01-01' } }));
  await page.goto('/?clip=metronome');
  const reload = page.getByRole('button', { name: 'A new version is out: reload' });
  await expect(reload).toBeVisible();
  await page.unroute('**/version.json');
  await reload.click();
  await expect(reload).toBeHidden(); // reloaded, and now up to date
});

test('the file pickers can be opened from the keyboard', async ({ page }) => {
  await page.goto('/?clip=metronome');
  for (const name of ['Audio file', 'Load your own video']) {
    await page.getByRole('button', { name }).focus();
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Enter');
    await chooser;
  }
});

test('a chorus line of 3 dances side by side, in step', async ({ page }) => {
  await openWithMetronome(page);
  await page.getByLabel('Dancers').selectOption('3 in step');
  // Three copies of the middle of the 480×360 frame (360 px each) with 5 px gaps.
  expect((await fred(page)).canvas).toEqual({ width: 3 * 360 + 2 * 5, height: 360 });
  await page.locator('#src-file').setInputFiles(fixture('click-120.wav'));
  await expect.poll(async () => (await fred(page)).drive, { timeout: 15_000 }).toBeGreaterThan(0.9);
  for (let i = 0; i < 5; i++) {
    const { clipTimes } = await fred(page);
    expect(clipTimes).toHaveLength(3);
    expect(new Set(clipTimes).size).toBe(1);
    await page.waitForTimeout(200);
  }
});

test('in a chorus line "a beat apart", each dancer copies the one before a beat later', async ({ page }) => {
  test.setTimeout(45_000);
  await openWithMetronome(page);
  await page.getByLabel('Style').selectOption('loop'); // plain looping keeps the arithmetic simple
  await page.getByLabel('Dancers').selectOption('Fill the screen, a beat apart'); // 3 × 2 on the page
  expect((await fred(page)).chorus).toEqual({ cols: 3, rows: 2, lag: 1 });
  await page.locator('#src-file').setInputFiles(fixture('click-120.wav'));
  // Wait until the leader is 5 beats in, so even the last dancer has started.
  await expect.poll(async () => (await fred(page)).beat, { timeout: 15_000 }).toBeGreaterThan(7);
  for (let i = 0; i < 5; i++) {
    const { clipTimes, timing } = await fred(page);
    expect(clipTimes).toHaveLength(6);
    // The metronome clip at 120 BPM: a beat of music is half a second of clip; it loops every 8 s.
    const loop = timing!.duration;
    for (let k = 1; k < 6; k++) {
      const behind = (clipTimes[0] - clipTimes[k] + loop) % loop;
      expect(behind, `dancer ${k + 1}`).toBeCloseTo(0.5 * k, 1);
    }
    await page.waitForTimeout(250);
  }
});

test('"Fill the screen" fits the grid to the screen in full screen, following rotation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); // a phone held upright
  // Like an iPhone, which has no Fullscreen API: full screen is the page's own layout.
  await page.addInitScript(() => {
    // @ts-expect-error: removing it
    delete Element.prototype.requestFullscreen;
  });
  await openWithMetronome(page);
  await page.getByLabel('Dancers').selectOption('Fill the screen, in step');
  expect((await fred(page)).chorus).toMatchObject({ cols: 3, rows: 2 }); // on the page: a preview
  await page.getByRole('button', { name: 'Full screen' }).click();
  await expect.poll(async () => (await fred(page)).chorus).toMatchObject({ cols: 2, rows: 4 });
  await page.setViewportSize({ width: 844, height: 390 }); // turned on its side
  await expect.poll(async () => (await fred(page)).chorus).toMatchObject({ cols: 4, rows: 2 });
  const { canvas } = await fred(page);
  expect(canvas.width / canvas.height).toBeCloseTo(2, 0); // about the screen's shape
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await fred(page)).chorus).toMatchObject({ cols: 3, rows: 2 });
});

test('in full screen on a phone held upright, one dancer fills the screen with a slice that follows him', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    // @ts-expect-error: removing it, like an iPhone, which has no Fullscreen API
    delete Element.prototype.requestFullscreen;
  });
  await page.goto('/?clip=rw-hat-stand');
  await expect.poll(async () => (await fred(page)).following, { timeout: 30_000 }).toBe(true);
  const frame = (await fred(page)).frameSize!;
  expect((await fred(page)).canvas.width).toBe(frame.width); // on the page: the whole frame

  await page.getByRole('button', { name: 'Full screen' }).click();
  await expect.poll(async () => (await fred(page)).canvas.width).toBeLessThan(frame.width);
  let s = await fred(page);
  expect(s.canvas.width / s.canvas.height).toBeCloseTo(390 / 844, 2); // the screen's shape: no bars
  // The slice follows the dancer (he's left of centre here), inside the frame.
  expect(s.cropStarts[0]).toBeGreaterThanOrEqual(0);
  expect(s.cropStarts[0]).toBeLessThanOrEqual(frame.width - s.canvas.width);
  expect(s.cropStarts[0]).not.toBe(Math.round((frame.width - s.canvas.width) / 2));

  await page.setViewportSize({ width: 844, height: 390 }); // on its side: wider than the film, so the whole frame
  await expect.poll(async () => (await fred(page)).canvas.width).toBe(frame.width);
  s = await fred(page);
  expect(s.cropStarts).toEqual([0]);
});

test('chorus panels follow each dancer as he moves', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/?clip=astaire-goddard-duet&dancers=3-canon');
  await expect.poll(async () => (await fred(page)).following, { timeout: 30_000 }).toBe(true);
  await page.getByRole('button', { name: 'Microphone' }).click();
  const starts = new Set<number>();
  await expect
    .poll(
      async () => {
        const s = await fred(page);
        const sw = Math.round(s.frameSize!.width * 0.75);
        for (const x of s.cropStarts) {
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThanOrEqual(s.frameSize!.width - sw);
          starts.add(Math.round(x));
        }
        return starts.size;
      },
      { timeout: 20_000, intervals: [250] },
    )
    .toBeGreaterThan(5); // the crops move with him
});

test('settings are remembered for next time, and the address is always a link to them', async ({ page }) => {
  await page.goto('/?clip=metronome');
  await expect.poll(async () => (await fred(page)).clip).toBe('metronome');
  await page.getByLabel('Style').selectOption('rock');
  await page.getByLabel('Dancers').selectOption('3, a beat apart');
  await page.locator('#offset').fill('40');
  await expect(page).toHaveURL(/\?clip=metronome&style=rock&dancers=3-canon$/); // the offset is this device's own

  await page.goto('/'); // the plain address: as I left it
  await expect.poll(async () => (await fred(page)).clip).toBe('metronome');
  await expect(page.getByLabel('Style')).toHaveValue('rock');
  await expect(page.getByLabel('Dancers')).toHaveValue('3-canon');
  await expect(page.getByLabel('Shuffle clips every')).not.toBeChecked();
  await expect(page.locator('#offset-out')).toHaveText('40 ms');
  const s = await fred(page);
  expect([s.style, s.chorus.lag, s.chorus.cols]).toEqual(['rock', 1, 3]);
});

test('"Fill the screen" decodes clips at their full size, for sharper big panels', async ({ page }) => {
  await page.goto('/?clip=astaire-goddard-duet');
  await expect.poll(async () => (await fred(page)).frameCount, { timeout: 30_000 }).toBeGreaterThan(0);
  expect((await fred(page)).frameSize).toEqual({ width: 480, height: 357 }); // one dancer: smaller frames, less memory

  await page.goto('/?clip=astaire-goddard-duet&dancers=fill');
  await expect.poll(async () => (await fred(page)).frameCount, { timeout: 30_000 }).toBeGreaterThan(0);
  const s = await fred(page);
  expect(s.frameSize).toEqual({ width: 640, height: 476 }); // the clip's own size
  expect(s.canvas).toEqual({ width: 1452, height: 958 }); // 3 × 2 panels of 480 × 476, 6 px apart
});

test('devices reporting little memory decode smaller frames', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'deviceMemory', { get: () => 2 }));
  await page.goto('/?clip=astaire-goddard-duet&dancers=fill');
  await expect.poll(async () => (await fred(page)).frameCount, { timeout: 30_000 }).toBeGreaterThan(0);
  expect((await fred(page)).frameSize?.width).toBe(360);
});

test('dragging the sync offset leaves the address alone (Safari refuses rapid rewrites)', async ({ page }) => {
  await page.addInitScript(() => {
    const original = history.replaceState.bind(history);
    (window as unknown as { rewrites: number }).rewrites = 0;
    history.replaceState = (...args: Parameters<History['replaceState']>) => {
      (window as unknown as { rewrites: number }).rewrites++;
      return original(...args);
    };
  });
  await page.goto('/?clip=metronome&style=rock');
  await expect.poll(async () => (await fred(page)).clip).toBe('metronome');
  const before = await page.evaluate(() => (window as unknown as { rewrites: number }).rewrites);
  await page.evaluate(() => {
    const slider = document.getElementById('offset') as HTMLInputElement;
    for (let i = 0; i < 300; i++) {
      slider.value = String((i % 60) * 10 - 300);
      slider.dispatchEvent(new Event('input'));
    }
  });
  expect(await page.evaluate(() => (window as unknown as { rewrites: number }).rewrites)).toBe(before);
  expect(page.url()).toMatch(/\?clip=metronome&style=rock$/);
});

test('a link opens exactly the set-up it was made from, whatever was remembered', async ({ page }) => {
  await page.goto('/?clip=metronome&style=loop');
  await page.getByLabel('Dancers').selectOption('3 in step'); // remembered...
  await page.goto('/?shuffle=4&dancers=fill-canon'); // ...but a link says exactly what it wants
  await expect(page.getByLabel('Dancers')).toHaveValue('fill-canon');
  await expect(page.getByLabel('Style')).toHaveValue('auto'); // left out of the link: the default
  await expect(page.getByLabel('Shuffle clips every')).toBeChecked();
  await expect(page.locator('#shuffle-bars')).toHaveValue('4');
  await expect.poll(async () => (await fred(page)).chorus).toEqual({ cols: 3, rows: 2, lag: 1 });
});

test('"Share link" copies a link to the set-up', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/?clip=metronome&dancers=fill');
  await expect.poll(async () => (await fred(page)).clip).toBe('metronome');
  const share = page.getByRole('button', { name: 'Share link' });
  await share.click();
  await expect(page.getByRole('button', { name: 'Link copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
  expect(page.url()).toMatch(/\?clip=metronome&dancers=fill$/);
  await expect(share).toBeVisible({ timeout: 5_000 }); // its label comes back
});

test('the tempo holds steady while the page is busy (beats are found on the audio thread)', async ({ page }) => {
  test.setTimeout(60_000);
  await openWithMetronome(page);
  // A struggling phone: the page stalls for 60 ms out of every 80, far longer than one look at the sound.
  await page.evaluate(() => {
    setInterval(() => {
      const until = performance.now() + 60;
      while (performance.now() < until);
    }, 80);
  });
  await page.getByRole('button', { name: 'Microphone' }).click();
  await expect.poll(async () => (await fred(page)).analysis).toBe('audio thread');
  const seen: number[] = [];
  const tempo = async () => {
    const bpm = (await fred(page)).bpm;
    seen.push(+bpm.toFixed(1));
    return bpm;
  };
  await expect
    .poll(async () => Math.abs((await tempo()) - 120) < 1.5, { timeout: 30_000, intervals: [500], message: 'settles on 120 BPM' })
    .toBe(true)
    .catch((err: Error) => {
      throw new Error(`${err.message}\ntempo every ½ s: ${seen.join(' ')}`);
    });
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(500);
    expect(Math.abs((await tempo()) - 120), `holds 120 BPM: ${seen.join(' ')}`).toBeLessThan(1.5);
  }
});

test("where the audio-thread analysis can't load, the page analyses the sound instead", async ({ page }) => {
  await page.addInitScript(() => {
    AudioWorklet.prototype.addModule = () => Promise.reject(new Error('not here'));
  });
  await openWithMetronome(page);
  await page.getByRole('button', { name: 'Microphone' }).click();
  await expect.poll(async () => (await fred(page)).source).toBe('mic');
  expect((await fred(page)).analysis).toBe('page');
  await expect.poll(async () => Math.abs((await fred(page)).bpm - 120), { timeout: 20_000 }).toBeLessThan(1.5);
});

test('the demo track plays with a credit, and he finds its beat', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/?clip=metronome');
  const credit = page.locator('#source-credit');
  await expect(credit).toBeHidden();
  await page.getByRole('button', { name: 'Demo track' }).click();
  await expect(page.getByRole('button', { name: 'Demo track' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#source-label')).toHaveText(/Hillbilly Swing/);
  // The licence (CC BY 4.0) asks for an easy-to-find credit, with links.
  await expect(credit).toBeVisible();
  await expect(credit).toContainText('Kevin MacLeod');
  await expect(credit.getByRole('link', { name: 'CC BY 4.0' })).toHaveAttribute('href', 'https://creativecommons.org/licenses/by/4.0/');

  // "Hillbilly Swing" is 145 BPM: the tracker settles on it, then holds it. (On a busy machine it
  // can take a while, passing through other tempos first, so wait for it to settle.)
  const seen: number[] = [];
  const tempo = async () => {
    const bpm = (await fred(page)).bpm;
    seen.push(Math.round(bpm));
    return bpm;
  };
  const history = () => `tempo every ¼ s: ${seen.join(' ')}`;
  await expect
    .poll(async () => Math.abs((await tempo()) - 145) < 3, { timeout: 30_000, intervals: [250], message: 'settles on 145 BPM' })
    .toBe(true)
    .catch((err: Error) => {
      throw new Error(`${err.message}\n${history()}`);
    });
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(250);
    expect(Math.abs((await tempo()) - 145), `holds 145 BPM: ${history()}`).toBeLessThan(5);
  }
  const s = await fred(page);
  expect(s.source).toBe('demo');
  expect(s.mediaTime).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(credit).toBeHidden();
  await expect(page.getByRole('button', { name: 'Demo track' })).toHaveAttribute('aria-pressed', 'false');
});

test('"Fill the screen" merges panels into bigger ones at shuffle cuts, alternating with individual panels', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/'); // the duet, with shuffle on
  await expect.poll(async () => (await fred(page)).frameCount, { timeout: 30_000 }).toBe(240);
  await page.getByLabel('Dancers').selectOption('Fill the screen, a beat apart'); // 3 × 2 on the page
  await page.locator('#shuffle-bars').selectOption('2'); // a cut every 4 s at 120 BPM
  await page.getByRole('button', { name: 'Microphone' }).click();

  const merged: boolean[] = [];
  await expect
    .poll(
      async () => {
        const s = await fred(page);
        merged.push(s.mosaic.some((p) => p.span === 2));
        return s.switches.length;
      },
      { timeout: 60_000, intervals: [250] },
    )
    .toBeGreaterThanOrEqual(3);

  const { switches, mosaicChanges, mosaic } = await fred(page);
  // Layouts change only at cuts, alternating merged and individual.
  expect(mosaicChanges.map((c) => c.beat)).toEqual(switches.map((s) => s.beat));
  mosaicChanges.forEach((c, i) => expect(c.merged).toBe(i % 2 === 0));
  expect(merged).toContain(true);
  // A merged 3 × 2 has 3 dancers (one big), an individual one 6.
  expect(mosaic.length).toBe(mosaic.some((p) => p.span === 2) ? 3 : 6);

  // Big panels come and go with the cuts, so with shuffle off every dancer has their own.
  await expect.poll(async () => (await fred(page)).mosaic.length, { timeout: 30_000 }).toBe(3);
  await page.getByLabel('Shuffle clips every').uncheck();
  expect((await fred(page)).mosaic.length).toBe(6);
});

test('style can be switched, with a hint saying what each style does', async ({ page }) => {
  await page.goto('/?clip=metronome');
  const style = page.getByLabel('Style');
  await expect(style).toHaveValue('auto');
  await expect(style).toHaveAccessibleDescription(/rocks gently in quiet passages/);
  await style.selectOption('rock');
  expect((await fred(page)).mode).toBe('rock');
  await expect(page.locator('#mode-hint')).toHaveText('Rocks back and forth on every beat, drifting slowly on through the clip.');
  await style.selectOption('loop');
  await expect(page.locator('#mode-hint')).toHaveText('Plays each clip forwards, then jumps back to its start.');
});

// ---------- session stats ----------

test('#stats in the address shows session stats over the dancing, and stays through address changes', async ({ page }) => {
  await page.goto('/?clip=metronome#stats');
  await expect.poll(async () => (await fred(page)).frameCount, { timeout: 15_000 }).toBeGreaterThan(100);
  const overlay = page.locator('#stats');
  await expect(overlay).toBeVisible();
  await expect(overlay).toContainText(/Session \d:\d\d · music 0:00 · no music/);
  await expect(overlay).toContainText(/Memory: clips [1-9]\d* MB \(1\)/);

  await page.getByRole('button', { name: 'Microphone' }).click();
  await expect(overlay).toContainText(/mic, audio thread$/m);
  await expect(overlay).toContainText(/Tempo 1(19|20|21)\.\d · range \d+\.\d–\d+\.\d · beat lost 0×/, { timeout: 20_000 });
  await expect(overlay).toContainText(/Frames \d+ fps · dropped \d+\.\d% · stalls \d+/);
  await expect(overlay).toContainText(/Every 5 min: fps \d+/);

  // Changing a setting rewrites the address: the stats stay on.
  await page.getByLabel('Style').selectOption('rock');
  await expect(page).toHaveURL(/\?clip=metronome&style=rock#stats$/);
  await expect(overlay).toBeVisible();
});

test('the stats are hidden unless asked for, and can be switched on and off without reloading', async ({ page }) => {
  await openWithMetronome(page);
  const overlay = page.locator('#stats');
  await expect(overlay).toBeHidden();
  await page.evaluate(() => (location.hash = 'stats'));
  await expect(overlay).toContainText('Session');
  await page.evaluate(() => (location.hash = ''));
  await expect(overlay).toBeHidden();
});

test('the stats count a stall you would see', async ({ page }) => {
  await openWithMetronome(page);
  await page.waitForTimeout(1500); // a second of steady frames, to measure the screen's refresh rate
  expect((await fred(page)).stats.stalls).toBe(0);
  await page.evaluate(() => {
    const until = performance.now() + 300;
    while (performance.now() < until);
  });
  await expect.poll(async () => (await fred(page)).stats.stalls).toBe(1);
  const { stats } = await fred(page);
  expect(stats.worstStallMs).toBeGreaterThan(250); // (frame times snap to the screen refresh)
  expect(stats.droppedShare).toBeGreaterThan(0);
});

// ---------- clips that match the energy ----------

test('shuffle cuts to calm clips in a quiet passage and lively ones when the music is loud', async ({ page }) => {
  test.setTimeout(60_000);
  await openWithMetronome(page);
  // The clips' liveliness ratings, split into halves as the app splits them.
  const rated: { id: string; energy: number }[] = await page.evaluate(async () =>
    ((await (await fetch('clips/clips.json')).json()) as { id: string; energy?: number }[]).flatMap((c) =>
      c.energy === undefined ? [] : [{ id: c.id, energy: c.energy }],
    ),
  );
  expect(rated.length).toBeGreaterThanOrEqual(4);
  const byEnergy = rated.sort((a, b) => a.energy - b.energy).map((c) => c.id);
  const calm = byEnergy.slice(0, byEnergy.length / 2);
  const lively = byEnergy.slice(byEnergy.length / 2);

  await page.locator('#shuffle-bars').selectOption('2'); // a cut every 4 s at 120 BPM
  await page.locator('#shuffle').check();
  // 120 BPM: loud for 8 s, quiet from 8 s to 18 s, loud again to 40 s.
  await page.locator('#src-file').setInputFiles(fixture('click-120-quiet-middle.wav'));

  await expect.poll(async () => (await fred(page)).energy, { timeout: 10_000 }).toBe('lively');

  await expect.poll(async () => (await fred(page)).energy, { timeout: 15_000, intervals: [250] }).toBe('calm');
  expect((await fred(page)).mediaTime).toBeGreaterThan(8); // not before the quiet part
  await expect.poll(async () => calm.includes((await fred(page)).clip!), { timeout: 15_000, intervals: [250], message: 'cuts to a calm clip' }).toBe(true);

  await expect.poll(async () => (await fred(page)).energy, { timeout: 15_000, intervals: [250] }).toBe('lively');
  expect((await fred(page)).mediaTime).toBeGreaterThan(18); // not before the music is loud again
  await expect.poll(async () => lively.includes((await fred(page)).clip!), { timeout: 15_000, intervals: [250], message: 'cuts to a lively clip' }).toBe(true);
});

// ---------- cuts on section changes ----------

test('shuffle cuts where the music moves into a new section, and carries on its bars from there', async ({ page }) => {
  test.setTimeout(60_000);
  await openWithMetronome(page);
  await page.locator('#shuffle-bars').selectOption('16'); // 32 s at 120 BPM: no regular cut during the track
  await page.locator('#shuffle').check();
  // 120 BPM; from 20 s an organ chord joins the beat.
  await page.locator('#src-file').setInputFiles(fixture('click-120-new-section.wav'));

  await expect.poll(async () => (await fred(page)).mediaTime ?? 0, { timeout: 25_000 }).toBeGreaterThan(19.5);
  expect((await fred(page)).sections).toEqual([]); // nothing new before then

  await expect.poll(async () => (await fred(page)).sections.length, { timeout: 5_000, intervals: [100] }).toBe(1);
  const s = await fred(page);
  expect(s.mediaTime).toBeLessThan(22); // heard within about a beat
  expect(s.sections[0].cut).toBe(true);
  expect(s.switches).toEqual([{ beat: s.sections[0].beat, id: s.clip, why: 'section' }]);
  expect(s.clip).not.toBe('metronome');
});

// ---------- smooth cuts ----------

test('clips are decoded a few frames at a time, so the page keeps drawing while the next one is prepared', async ({ page }) => {
  // Regression: fed a whole clip at once, Safari queued so much graphics work that the page
  // stalled for 150-500 ms at every shuffle cut.
  await page.addInitScript(() => {
    const w = window as unknown as { decodeCalls: number[] };
    w.decodeCalls = [];
    if (typeof VideoDecoder === 'undefined') return;
    const decode = VideoDecoder.prototype.decode;
    VideoDecoder.prototype.decode = function (this: VideoDecoder, chunk: EncodedVideoChunk) {
      w.decodeCalls.push(performance.now());
      return decode.call(this, chunk);
    };
  });
  await page.goto('/?clip=metronome');
  test.skip(!(await hasWebCodecs(page)), "this browser's WebCodecs can't decode H.264");
  await expect.poll(async () => (await fred(page)).frameCount, { timeout: 15_000 }).toBeGreaterThan(100);
  const calls = await page.evaluate(() => (window as unknown as { decodeCalls: number[] }).decodeCalls);
  expect(calls.length).toBeGreaterThan(100);
  // Group the calls into bursts with no pause between them: none bigger than a few frames.
  const bursts = [1];
  for (let i = 1; i < calls.length; i++) {
    if (calls[i] - calls[i - 1] < 8) bursts[bursts.length - 1]++;
    else bursts.push(1);
  }
  expect(Math.max(...bursts)).toBeLessThanOrEqual(6);
});
