import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';

type Fred = {
  bpm: number;
  beat: number;
  drive: number;
  source: string | null;
  frameCount: number;
  frame: number;
  clipTime: number;
  mode: string;
  confidence: number;
};

const fred = (page: Page) => page.evaluate(() => {
  const f = (window as unknown as { fred: Fred }).fred;
  return { bpm: f.bpm, beat: f.beat, drive: f.drive, source: f.source, frameCount: f.frameCount, frame: f.frame, clipTime: f.clipTime, mode: f.mode, confidence: f.confidence };
});

async function waitForClip(page: Page) {
  await expect.poll(async () => (await fred(page)).frameCount, { timeout: 15_000 }).toBeGreaterThan(100);
}

test('loads the page and decodes the default clip', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/?clip=metronome');
  await expect(page.getByRole('heading', { name: "Fred D'Astaire" })).toBeVisible();
  await waitForClip(page);
  // 8 s at 24 fps.
  expect((await fred(page)).frameCount).toBe(192);
  await expect(page.locator('#loading')).toBeHidden();
  expect(errors).toEqual([]);
});

test('without music the dancer stands still', async ({ page }) => {
  await page.goto('/?clip=metronome');
  await waitForClip(page);
  const before = await fred(page);
  await page.waitForTimeout(1000);
  const after = await fred(page);
  expect(after.clipTime).toBe(before.clipTime);
  await expect(page.locator('#bpm')).toHaveText('--');
  await expect(page.locator('#status')).toHaveText(/Choose a music source/);
});

test('locks on to 120 BPM from the microphone and dances', async ({ page }) => {
  await page.goto('/?clip=metronome');
  await waitForClip(page);
  await page.getByRole('button', { name: 'Microphone' }).click();

  await expect.poll(async () => (await fred(page)).source).toBe('mic');
  await expect.poll(async () => (await fred(page)).bpm, { timeout: 20_000 }).toBeGreaterThan(117);
  const { bpm } = await fred(page);
  expect(bpm).toBeLessThan(123);
  await expect(page.locator('#bpm')).toHaveText(/^1(19|20|21)\.\d$/);

  // Clip tempo is also 120, so speed should read ~1.00×.
  await expect(page.locator('#speed')).toHaveText(/^(0\.9[89]|1\.0[012])×$/);

  // The clip is being scrubbed: once the phase has settled after lock-on, beats
  // advance at ~2 per second of *audio* time (measured on the page's own clock,
  // so a busy test machine doesn't skew it) and the frame on screen changes.
  const beatAt = () => page.evaluate(() => (window as unknown as { fred: { beatAt: { beat: number; time: number } } }).fred.beatAt);
  await page.waitForTimeout(3000);
  const a = await fred(page);
  const t0 = await beatAt();
  await page.waitForTimeout(3000);
  const t1 = await beatAt();
  const b = await fred(page);
  const beatsPerSecond = (t1.beat - t0.beat) / (t1.time - t0.time);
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
  await page.goto('/?clip=metronome');
  await waitForClip(page);
  await page.locator('#src-file').setInputFiles(fileURLToPath(new URL('./fixtures/click-100.wav', import.meta.url)));
  await expect.poll(async () => (await fred(page)).source).toBe('file');
  await expect.poll(async () => (await fred(page)).bpm, { timeout: 20_000 }).toBeGreaterThan(97);
  expect((await fred(page)).bpm).toBeLessThan(103);
  await expect(page.locator('#speed')).toHaveText(/^0\.8[2-4]×$/);
});

test('beats land on the music\'s beats, not just at the right speed', async ({ page }) => {
  await page.goto('/?clip=metronome');
  await waitForClip(page);
  // The 100 BPM file has a kick exactly at 0 s, 0.6 s, 1.2 s, ...
  await page.locator('#src-file').setInputFiles(fileURLToPath(new URL('./fixtures/click-100.wav', import.meta.url)));
  await expect.poll(async () => (await fred(page)).bpm, { timeout: 20_000 }).toBeGreaterThan(97);
  await page.waitForTimeout(3000); // let the phase settle

  const errors: number[] = [];
  for (let i = 0; i < 10; i++) {
    const { phase, mediaTime } = await page.evaluate(() => (window as unknown as { fred: { sync: { phase: number; mediaTime: number } } }).fred.sync);
    const truth = ((mediaTime * 100) / 60) % 1;
    let err = phase - truth;
    err -= Math.round(err); // wrap to [-0.5, 0.5)
    errors.push(err);
    await page.waitForTimeout(170);
  }
  const mean = errors.reduce((a, b) => a + b, 0) / errors.length;
  console.log('phase errors (beats):', errors.map((e) => e.toFixed(3)).join(' '), 'mean', mean.toFixed(3));
  // Within a tenth of a beat (60 ms at 100 BPM).
  expect(Math.abs(mean)).toBeLessThan(0.1);
});

test('stop button disconnects the music and the dancer eases to a halt', async ({ page }) => {
  await page.goto('/?clip=metronome');
  await waitForClip(page);
  await page.getByRole('button', { name: 'Microphone' }).click();
  await expect.poll(async () => (await fred(page)).drive, { timeout: 20_000 }).toBeGreaterThan(0.9);
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect.poll(async () => (await fred(page)).drive, { timeout: 10_000 }).toBe(0);
  await expect(page.locator('#bpm')).toHaveText('--');
});

test('falls back to the next format when a clip will not open', async ({ page }) => {
  // Make the WebM fail, as it does in browsers without WebM support.
  await page.route('**/metronome.webm', (route) => route.fulfill({ status: 200, contentType: 'video/webm', body: 'not a video' }));
  await page.goto('/?clip=metronome');
  await waitForClip(page);
});

test('ships the Fred Astaire clips, silent, with the duet as default', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#clip')).toHaveValue('duet');
  await expect.poll(async () => (await fred(page)).frameCount, { timeout: 30_000 }).toBeGreaterThanOrEqual(239); // ~10 s at 24 fps
  await expect(page.locator('#credit')).toContainText('Second Chorus');
  await page.locator('#clip').selectOption('solo');
  await expect.poll(async () => (await page.evaluate(() => (window as unknown as { fred: { timing: { bpm: number } } }).fred.timing.bpm)), { timeout: 30_000 }).toBe(119.6);
});

type Debug = { switches: { beat: number; id: string }[]; decoded: string[]; decodedMB: number; clip: string | null };
const debugState = (page: Page) =>
  page.evaluate(() => {
    const f = (window as unknown as { fred: Debug }).fred;
    return { switches: f.switches, decoded: f.decoded, decodedMB: f.decodedMB, clip: f.clip };
  });

test('shuffle cuts between clips on bar lines, keeping only two decoded at a time', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/?clip=metronome');
  await waitForClip(page);
  const pool: string[] = await page.evaluate(async () => {
    const list: { id: string; shuffle?: boolean }[] = await (await fetch('clips/clips.json')).json();
    return list.filter((c) => c.shuffle !== false).map((c) => c.id);
  });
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
        const s = await debugState(page);
        maxDecoded = Math.max(maxDecoded, s.decoded.length);
        maxMB = Math.max(maxMB, s.decodedMB);
        return s.switches.length;
      },
      { timeout: 60_000, intervals: [250] },
    )
    .toBeGreaterThanOrEqual(4);
  expect(maxDecoded).toBeLessThanOrEqual(2);
  expect(maxMB).toBeLessThan(400);

  const { switches, clip } = await debugState(page);
  for (const s of switches) expect(s.beat % 8).toBe(0); // on the 2-bar grid
  for (let i = 1; i < switches.length; i++) expect(switches[i].id).not.toBe(switches[i - 1].id); // never repeats
  for (const s of switches) expect(pool).toContain(s.id); // the test clip is left out
  expect(clip).not.toBe('metronome');
  await expect(page.locator('#clip')).toHaveValue(clip!);
});

test('full screen hides the controls and fills the window with the dance', async ({ page }) => {
  await page.goto('/?clip=metronome');
  await waitForClip(page);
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

test('the F shortcut does not fire while typing in a field', async ({ page }) => {
  await page.goto('/?clip=metronome');
  await page.locator('#clip-bpm').focus();
  await page.keyboard.press('f');
  await expect(page.locator('body')).not.toHaveClass(/immersive/);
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

test('style can be switched', async ({ page }) => {
  await page.goto('/?clip=metronome');
  await page.getByLabel('Style').selectOption('rock');
  expect((await fred(page)).mode).toBe('rock');
});
