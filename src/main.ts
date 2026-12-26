/**
 * Wires the page together: music sources → beat clock → clip library → canvas.
 * The logic lives in the modules it imports; this file is UI glue.
 */

import { AudioEngine } from './audio/engine';
import { DEMO_TRACK, openDemo, openFile, openMic, openTabAudio, type AudioSource } from './audio/sources';
import { ClipLibrary, clipFromEntry, timingOf, type Clip, type ClipEntry } from './clips/library';
import { AutoStyle, STYLES, type Style } from './sync/autoStyle';
import {
  CHORUSES,
  Canon,
  chorusLayout,
  chorusTimes,
  gridFor,
  isMerged,
  nextMosaic,
  singles,
  type Chorus,
  type ChorusLayout,
  type Grid,
  type Mosaic,
} from './sync/chorus';
import { clipBeatCount, clipTimeFor, speedRatio, type Mode } from './sync/choreo';
import { wantedEnergy, type Energy } from './sync/energyMatch';
import { ShuffleSchedule, cutsAtSection } from './sync/shuffle';
import { initFullscreen } from './ui/fullscreen';
import { Recording, canRecord, clockTime, download, pickFormat } from './ui/recorder';
import { initShare } from './ui/share';
import { SessionStats, statsLines, type StatsReading } from './ui/stats';
import { saveSettings, startingSettings, toLink, type Settings } from './ui/settings';
import { initVersion } from './ui/version';
import { initWakeLock } from './ui/wakeLock';
import { cropStart, findDancer } from './video/focus';
import { decodeWidth, drawFrameAt, extractFirstPlayable } from './video/frames';
import { Upscaler, upscaledSize } from './video/upscale';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const canvas = $<HTMLCanvasElement>('screen');
const g = canvas.getContext('2d')!;
/** Draws the canvas at the screen's resolution, sharper than the browser's stretching (null without WebGL). */
const upscaler = Upscaler.create($<HTMLCanvasElement>('upscaled'));
/** Screen pixels the upscaler draws at, or null while the browser stretches the canvas itself. */
let upscale: { width: number; height: number } | null = null;
let upscaleStale = true;
const ui = {
  stage: $('stage'),
  bpm: $<HTMLOutputElement>('bpm'),
  speed: $<HTMLOutputElement>('speed'),
  beat: $('beat'),
  level: $<HTMLMeterElement>('level'),
  status: $('status'),
  stats: $('stats'),
  loading: $('loading'),
  loadingPct: $('loading-pct'),
  sourceLabel: $('source-label'),
  sourceCredit: $('source-credit'),
  srcDemo: $<HTMLButtonElement>('src-demo'),
  srcMic: $<HTMLButtonElement>('src-mic'),
  srcTab: $<HTMLButtonElement>('src-tab'),
  tabHint: $('tab-hint'),
  srcFileButton: $<HTMLButtonElement>('src-file-button'),
  srcFile: $<HTMLInputElement>('src-file'),
  srcStop: $<HTMLButtonElement>('src-stop'),
  clip: $<HTMLSelectElement>('clip'),
  clipFileButton: $<HTMLButtonElement>('clip-file-button'),
  clipFile: $<HTMLInputElement>('clip-file'),
  shuffle: $<HTMLInputElement>('shuffle'),
  shuffleBars: $<HTMLSelectElement>('shuffle-bars'),
  mode: $<HTMLSelectElement>('mode'),
  modeHint: $('mode-hint'),
  chorus: $<HTMLSelectElement>('chorus'),
  clipBpm: $<HTMLInputElement>('clip-bpm'),
  clipFirstBeat: $<HTMLInputElement>('clip-first-beat'),
  offset: $<HTMLInputElement>('offset'),
  offsetOut: $<HTMLOutputElement>('offset-out'),
  fullscreen: $<HTMLButtonElement>('fullscreen'),
  share: $<HTMLButtonElement>('share'),
  record: $<HTMLButtonElement>('record'),
  credit: $('credit'),
  version: $('version'),
};

// ---------- settings ----------

/** Where settings are remembered (null where the browser refuses storage). */
const store = (() => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
})();
/** A link's set-up, or what was remembered last time. */
const initial = startingSettings(location.search, store, {
  styles: STYLES.map((s) => s.id),
  dancers: CHORUSES.map((c) => c.id),
  bars: [...ui.shuffleBars.options].map((o) => Number(o.value)),
});
ui.shuffleBars.value = String(initial.bars);
ui.offset.value = String(initial.offsetMs);
ui.offsetOut.textContent = `${initial.offsetMs} ms`;

const deviceMemory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;

let engine: AudioEngine | null = null;
// The width is read as each clip starts decoding: after going full screen or switching to
// "Fill the screen", clips decode sharper from the next one on.
const library = new ClipLibrary(async (srcs, onProgress) => {
  const set = await extractFirstPlayable(srcs, { onProgress, maxWidth: decodeWidth({ deviceMemory, fillTheScreen: chorus.grid === 'fill', fullScreen: fullscreen.isImmersive() }) });
  // Find the dancer in the background, so crops can follow him (they stay centred until then).
  findDancer(set).then(
    (focus) => (set.focus = focus),
    (err) => console.warn("Couldn't find the dancer:", err),
  );
  return set;
});
const schedule = new ShuffleSchedule(parseInt(ui.shuffleBars.value, 10));
/** The style picked in the menu, and the mode it resolves to on screen (Auto picks one as it goes). */
let style = initial.style as Style;
let mode: Mode = 'pingpong';
const auto = new AutoStyle();
let offsetSec = initial.offsetMs / 1000;
let shownFrame = -1;
let chorus: Chorus = CHORUSES.find((c) => c.id === initial.dancers) ?? CHORUSES[0];
let grid: Grid = { cols: 1, rows: 1 };
/** How the grid's panels are grouped: "Fill the screen" merges some into bigger panels at shuffle cuts. */
let mosaic: Mosaic = singles(grid);
let lastMerged: Mosaic | null = null;
let layout: ChorusLayout = chorusLayout(1, 1, grid);
const canon = new Canon<Clip>();
/** Each dancer's clip time this frame (the leader's first). */
let clipTimes: number[] = [];
/** Where each dancer's crop starts in the frame this frame (following the dancer). */
let cropStarts: number[] = [];
let clipTime = 0;
let customCount = 0;
const CUSTOM_PREFIX = 'custom-';
/** What was last drawn, so an unchanged picture isn't redrawn 60 times a second. */
let drawn: { clip: Clip | null; times: number[] } = { clip: null, times: [] };
/** Recent clip switches made by shuffle, and style changes made by Auto: for tests and debugging. */
const switches: { beat: number; id: string; why: 'bars' | 'section' }[] = [];
/** New sections of the music heard (on the dancer's beats), and whether the shuffle cut there. */
const sections: { beat: number; cut: boolean }[] = [];
const styleChanges: { beat: number; mode: Mode }[] = [];
const mosaicChanges: { beat: number; merged: boolean }[] = [];
const LOG_LENGTH = 100;
function log<T>(list: T[], entry: T) {
  list.push(entry);
  if (list.length > LOG_LENGTH) list.shift();
}
const wakeLock = initWakeLock();
// "Fill the screen" picks its grid from the screen's shape in full screen.
const fullscreen = initFullscreen(ui.fullscreen, ui.stage, () => sizeCanvas());

// ---------- status line ----------

/**
 * The message over the picture. `kind` says when it should clear: hints clear
 * once the dancing starts; errors stay until the next action.
 */
type StatusKind = 'none' | 'hint' | 'error';
let statusKind: StatusKind = 'none';
const HINT_IDLE = 'Press Demo track, or choose a music source below, to start the dancing.';
const HINT_LISTENING = 'Listening for the beat…';

function setStatus(text: string, kind: StatusKind = text ? 'error' : 'none') {
  ui.status.textContent = text;
  statusKind = kind;
}

/** Set text only when it changes: writing the DOM every frame costs style and layout work. */
function setText(el: HTMLElement, text: string) {
  if (el.textContent !== text) el.textContent = text;
}

/** Beat position the dancer follows, including the user's sync offset. */
function beatPosition(): number {
  const clock = engine?.clock;
  if (!clock) return 0;
  return clock.position + (offsetSec * clock.bpm * clock.drive) / 60;
}

// ---------- music sources ----------

async function connect(open: (ctx: AudioContext) => Promise<AudioSource>, button?: HTMLButtonElement) {
  engine ??= new AudioEngine();
  setStatus('');
  try {
    const src = await engine.use(open);
    src.onended = () => {
      if (engine?.source === src) disconnect('The music source stopped.');
    };
    ui.sourceLabel.textContent = `Listening to: ${src.label}`;
    showCredit(src.kind === 'demo' ? DEMO_TRACK.credit : '');
    ui.srcStop.disabled = false;
    for (const b of sourceButtons) b.setAttribute('aria-pressed', String(b === button));
    wakeLock.set(true);
    setStatus(HINT_LISTENING, 'hint');
  } catch (err) {
    const e = err as Error;
    setStatus(e.name === 'NotAllowedError' ? 'Permission was refused.' : e.message);
  }
}

function disconnect(message = '') {
  engine?.stop();
  wakeLock.set(false);
  ui.srcStop.disabled = true;
  ui.sourceLabel.textContent = 'No music connected.';
  showCredit('');
  for (const b of sourceButtons) b.setAttribute('aria-pressed', 'false');
  setStatus(message);
}

/** Buttons that stay lit while their source is playing. */
const sourceButtons = [ui.srcDemo, ui.srcMic, ui.srcTab];

/** Credit the music playing, when its licence asks for it (trusted HTML, from the code). */
function showCredit(html: string) {
  ui.sourceCredit.innerHTML = html;
  ui.sourceCredit.hidden = !html;
}

ui.srcDemo.addEventListener('click', () => connect(openDemo, ui.srcDemo));
ui.srcMic.addEventListener('click', () => connect(openMic, ui.srcMic));
ui.srcTab.addEventListener('click', () => connect(openTabAudio, ui.srcTab));
// Phones and tablets can't share tab audio (iPhone Safari has getDisplayMedia, but not for audio),
// nor can some browsers: say so up front instead of failing on a tap. A touch screen with no
// mouse or trackpad means a phone or tablet.
const touchOnly = !matchMedia('(any-pointer: fine)').matches;
if (!navigator.mediaDevices?.getDisplayMedia || touchOnly) {
  ui.srcTab.disabled = true;
  ui.tabHint.hidden = false;
}
ui.srcFileButton.addEventListener('click', () => ui.srcFile.click());
ui.srcFile.addEventListener('change', () => {
  const file = ui.srcFile.files?.[0];
  if (file) connect((ctx) => openFile(ctx, file));
  ui.srcFile.value = '';
});
ui.srcStop.addEventListener('click', () => disconnect());

// ---------- clips ----------

library.onError = (clip, err, byHand) => {
  // A clip the shuffle was preparing in the background is skipped quietly (and retried once).
  if (byHand) setStatus(`Couldn't load "${clip.title}": ${err.message}`);
  else console.warn(`Shuffle skipped "${clip.title}": ${err.message}`);
};

/** Put a decoded clip on screen and show its settings. */
function show(clip: Clip) {
  if (!clip.frames) return;
  sizeCanvas(clip);
  ui.clip.value = clip.id;
  ui.clipBpm.value = String(clip.bpm);
  ui.clipFirstBeat.value = String(clip.firstBeat);
  ui.credit.innerHTML = clip.credit;
}

/**
 * Size the canvas for the clip and the dancers. "Fill the screen" picks its grid
 * from the screen's shape in full screen, so this runs again on resize or rotation.
 */
function sizeCanvas(clip: Clip | null = library.current) {
  if (!clip?.frames) return;
  const { width, height } = clip.frames;
  const screenAspect = fullscreen.isImmersive() ? window.innerWidth / window.innerHeight : null;
  const nextGrid = gridFor(chorus, screenAspect, width, height);
  if (nextGrid.cols !== grid.cols || nextGrid.rows !== grid.rows) {
    grid = nextGrid;
    mosaic = singles(grid); // a merged layout doesn't carry over to a different grid
  }
  const next = chorusLayout(width, height, grid, mosaic, screenAspect);
  if (JSON.stringify(next) === JSON.stringify(layout)) return sizeUpscale(); // unchanged: keep the picture
  layout = next;
  if (canvas.width !== layout.width || canvas.height !== layout.height) {
    canvas.width = layout.width; // (resizing clears the canvas)
    canvas.height = layout.height;
  } else {
    g.clearRect(0, 0, canvas.width, canvas.height); // a new mosaic: clear the old panels' edges from the gaps
  }
  drawn = { clip: null, times: [] };
  sizeUpscale();
}
window.addEventListener('resize', () => sizeCanvas());

/**
 * Whether, and at what size, to draw the picture through the upscaler, for the canvas as it's now shown: in full
 * screen, where each film pixel is several screen pixels across. (In the page it's enlarged too little to matter.)
 */
function sizeUpscale() {
  const box = ui.stage.getBoundingClientRect();
  const next = upscaler && fullscreen.isImmersive() ? upscaledSize(canvas.width, canvas.height, box.width, box.height, window.devicePixelRatio || 1) : null;
  if (JSON.stringify(next) === JSON.stringify(upscale)) return;
  upscale = next;
  upscaleStale = true;
  ui.stage.classList.toggle('upscaling', upscale !== null);
}

/** Pick a clip by hand: decode it (with a progress overlay) and start it from its first beat. */
async function choose(clip: Clip) {
  ui.loadingPct.textContent = '0%';
  ui.loading.hidden = !!clip.frames;
  const ok = await library.choose(clip, (f) => (ui.loadingPct.textContent = `${Math.round(f * 100)}%`));
  ui.loading.hidden = true;
  if (ok) {
    show(clip);
    schedule.restart(beatPosition());
    auto.restart();
    remember();
  } else if (library.current) {
    ui.clip.value = library.current.id; // keep the menu in step with what's on screen
  }
}

/** Add a clip to the library and the clip menu: under a heading if it has a group, otherwise above all headings. */
function addClip(clip: Clip, group?: string) {
  library.add(clip);
  const option = new Option(clip.title, clip.id);
  if (group) menuGroup(group).append(option);
  else ui.clip.insertBefore(option, ui.clip.querySelector('optgroup'));
}

function menuGroup(label: string): HTMLOptGroupElement {
  const existing = [...ui.clip.querySelectorAll('optgroup')].find((g) => g.label === label);
  if (existing) return existing;
  const group = document.createElement('optgroup');
  group.label = label;
  ui.clip.append(group);
  return group;
}

async function loadClipList() {
  // 'no-cache' asks the server whether the list changed (cheap if not), so a new deploy's clips show at once.
  const res = await fetch(new URL('clips/clips.json', document.baseURI), { cache: 'no-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const entries: ClipEntry[] = await res.json();
  for (const e of entries) addClip(clipFromEntry(e, document.baseURI), e.group);
}

ui.clip.addEventListener('change', () => {
  const clip = library.clips.get(ui.clip.value);
  if (clip) choose(clip);
});
ui.clipFileButton.addEventListener('click', () => ui.clipFile.click());
ui.clipFile.addEventListener('change', () => {
  const file = ui.clipFile.files?.[0];
  if (!file) return;
  const clip: Clip = {
    id: `${CUSTOM_PREFIX}${++customCount}`,
    title: file.name,
    srcs: [URL.createObjectURL(file)],
    bpm: 120,
    firstBeat: 0,
    credit: 'Your own video. Set its tempo under Fine-tuning.',
    shuffle: true,
  };
  addClip(clip);
  choose(clip);
  ui.clipFile.value = '';
});

ui.shuffle.addEventListener('change', () => {
  if (ui.shuffle.checked) {
    schedule.restart(beatPosition());
    auto.restart();
  } else {
    setMosaic(singles(grid)); // big panels come and go with the cuts: none without them
  }
  library.setShuffling(ui.shuffle.checked);
  remember();
});
ui.shuffleBars.addEventListener('change', () => {
  schedule.barsPerClip = parseInt(ui.shuffleBars.value, 10);
  remember();
});

/** The kind of clip the music wants now (null: any), from how loud it is. */
let energyWanted: Energy | null = null;
/** Time to allow for decoding a clip: a planned clip is only swapped for one that suits the music if there's this long before the cut. */
const DECODE_SEC = 5;

/** Match the shuffle's clips to the music's energy: calm clips for quiet passages, lively ones for loud. */
function matchEnergy(beatPos: number, bpm: number, live: boolean) {
  if (!live || !engine) return;
  const want = wantedEnergy(engine.energy.quietness, energyWanted);
  if (want === energyWanted) return;
  energyWanted = want;
  const secondsLeft = ((schedule.segmentEnd - beatPos) * 60) / bpm;
  library.setEnergy(want, secondsLeft >= DECODE_SEC);
}

function setMosaic(m: Mosaic) {
  mosaic = m;
  sizeCanvas();
}

/**
 * Cut to the planned clip, if it has finished decoding: at each segment boundary,
 * and where the music moves into a new section (which starts a segment there,
 * so the regular cuts follow the music's phrases from then on).
 */
function shuffleStep(beatPos: number) {
  const section = engine?.takeSection() ?? null;
  if (section !== null && engine) {
    // On the dancer's beats, which include the sync offset.
    const beat = Math.round(section + beatPos - engine.clock.position);
    const cut = cutsAtSection(beat, { shuffling: ui.shuffle.checked, segmentStart: schedule.segmentStart, nextReady: library.nextReady });
    log(sections, { beat, cut });
    if (cut) {
      schedule.restartAt(beat);
      return cutToNext('section');
    }
  }
  if (ui.shuffle.checked && schedule.advance(beatPos)) cutToNext('bars');
}

function cutToNext(why: 'bars' | 'section') {
  const next = library.advance();
  auto.restart(); // a new segment starts its clip (or the same one, if the next isn't ready) from its first beat
  if (next) {
    if (chorus.grid === 'fill') {
      mosaic = nextMosaic(grid, mosaic, lastMerged); // alternate between individual and merged panels
      if (isMerged(mosaic)) lastMerged = mosaic;
      log(mosaicChanges, { beat: schedule.segmentStart, merged: isMerged(mosaic) });
    }
    show(next); // lays out the new mosaic too
    log(switches, { beat: schedule.segmentStart, id: next.id, why });
  }
}

// ---------- tuning ----------

function setStyle(s: Style) {
  style = s;
  ui.modeHint.textContent = STYLES.find((x) => x.id === s)?.hint ?? '';
  if (s === 'auto') auto.restart();
  else mode = s;
}
ui.mode.replaceChildren(...STYLES.map((s) => new Option(s.label, s.id, s.id === style, s.id === style)));
ui.mode.addEventListener('change', () => {
  setStyle(ui.mode.value as Style);
  remember();
});
setStyle(style);
ui.chorus.replaceChildren(...CHORUSES.map((c) => new Option(c.label, c.id, c === chorus, c === chorus)));
ui.chorus.addEventListener('change', () => {
  chorus = CHORUSES.find((c) => c.id === ui.chorus.value) ?? CHORUSES[0];
  setMosaic(singles(grid)); // start afresh with individual panels (a new grid, if it changes, starts that way too)
  remember();
});
ui.clipBpm.addEventListener('input', () => {
  const v = parseFloat(ui.clipBpm.value);
  if (library.current && v >= 40 && v <= 240) library.current.bpm = v;
});
ui.clipFirstBeat.addEventListener('input', () => {
  const v = parseFloat(ui.clipFirstBeat.value);
  const clip = library.current;
  if (clip && v >= 0 && v < timingOf(clip).duration) clip.firstBeat = v;
});
ui.offset.addEventListener('input', () => {
  offsetSec = parseInt(ui.offset.value, 10) / 1000;
  ui.offsetOut.textContent = `${ui.offset.value} ms`;
  keepRecordingInStep();
  remember();
});

/** The settings in use now. Your own videos aren't remembered: they only exist until the page closes. */
function currentSettings(): Settings {
  const clip = library.current;
  return {
    clip: clip && !clip.id.startsWith(CUSTOM_PREFIX) ? clip.id : null,
    style,
    dancers: chorus.id,
    shuffle: ui.shuffle.checked,
    bars: schedule.barsPerClip,
    offsetMs: Math.round(offsetSec * 1000),
  };
}

/** Remember the settings for next time, and keep the address a link to them (so it can be shared or bookmarked). */
function remember() {
  const s = currentSettings();
  saveSettings(store, s);
  // Only when the link changes: dragging the offset slider (not in links) would otherwise
  // rewrite it dozens of times a second, and Safari refuses more than 100 times in 10 s.
  const address = location.pathname + toLink(s) + location.hash;
  if (address === location.pathname + location.search + location.hash) return;
  try {
    history.replaceState(history.state, '', address);
  } catch {
    // Refused for now: the next change tries again.
  }
}

// The address is always a link to the current set-up (see remember), so that's what is shared.
initShare(ui.share, touchOnly);

initVersion(ui.version);

// ---------- recording ----------

/** The recording being made, if any. */
let recording: Recording | null = null;

// On a computer only, like sharing tab audio (see touchOnly above).
ui.record.hidden = !canRecord(touchOnly);
ui.record.addEventListener('click', () => (recording ? finishRecording() : startRecording()));

function startRecording() {
  const format = pickFormat((t) => MediaRecorder.isTypeSupported(t));
  if (!format) return;
  engine ??= new AudioEngine(); // records silence until some music is connected
  try {
    const audio = engine.recordingAudio();
    keepRecordingInStep();
    recording = new Recording(canvas, audio, format);
  } catch (err) {
    setStatus(`Couldn't start recording: ${(err as Error).message}`);
    return;
  }
  ui.record.setAttribute('aria-pressed', 'true');
}

/** Stop recording, and download the video. */
async function finishRecording() {
  const rec = recording;
  if (!rec) return;
  recording = null;
  ui.record.setAttribute('aria-pressed', 'false');
  setText(ui.record, 'Record');
  const video = await rec.stop();
  if (video.size) download(video, rec.name);
  if (rec.error) setStatus(`The recording stopped: ${rec.error}${video.size ? ' (what was recorded has been saved)' : ''}`);
  else if (!video.size) setStatus('Nothing was recorded.');
}

/** The sync offset holds the dancer back (negative) for slow speakers, which the recording doesn't go through: hold its music back too. */
function keepRecordingInStep() {
  engine?.setRecordingDelay(-offsetSec);
}

/** Each frame: copy the picture into the recording (every frame, so the video's frame rate is steady even while he stands still). */
function recordStep() {
  if (!recording) return;
  if (recording.due) return void finishRecording();
  recording.draw(canvas);
  setText(ui.record, `Stop recording ${clockTime(recording.seconds)}`);
}

// ---------- session stats ----------

/** Collected all the time, so switching the overlay on shows the whole session; shown with #stats in the address. */
const stats = new SessionStats(performance.now());
const STATS_EVERY_MS = 500;
let statsShownAt = -Infinity;
/** Read once a second: adding up the clips' memory every frame would be wasted work. */
let memory = { clipsMB: 0, clips: 0, heapMB: null as number | null, at: -Infinity };

function showStatsIfAsked() {
  ui.stats.hidden = location.hash !== '#stats';
  statsShownAt = -Infinity; // fill it in on the next frame
}
window.addEventListener('hashchange', showStatsIfAsked);
showStatsIfAsked();

function readMemory(now: number) {
  if (now - memory.at < 1000) return;
  const heap = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
  memory = { clipsMB: library.decodedBytes() / 1e6, clips: library.decoded().length, heapMB: heap ? heap / 1e6 : null, at: now };
}

function recordStats(now: number, workMs: number, live: boolean, bpm: number) {
  readMemory(now);
  const reading: StatsReading = { listening: !!engine?.source, live, bpm, clipsMB: memory.clipsMB, clips: memory.clips, heapMB: memory.heapMB };
  stats.frame(now, workMs, reading);
  if (ui.stats.hidden || now - statsShownAt < STATS_EVERY_MS) return;
  statsShownAt = now;
  // The audio's state only when something is wrong: e.g. "suspended" after a phone call.
  const state = engine && engine.ctx.state !== 'running' ? `, ${engine.ctx.state}` : '';
  const audio = engine?.source ? `${engine.source.kind}, ${engine.analysis}${state}` : 'no music';
  setText(ui.stats, statsLines(stats.summary(now), audio).join('\n'));
}

// ---------- render loop ----------

/** Resolve the style to a mode for this frame, and the beat to look up in the clip with it. */
function styledBeat(localBeat: number, timing: ReturnType<typeof timingOf>): number {
  if (style !== 'auto') {
    mode = style;
    return localBeat;
  }
  const before = auto.switchedAt;
  auto.update(localBeat, clipBeatCount(timing), engine?.energy.quietness ?? 0);
  if (auto.switchedAt !== before && auto.switchedAt !== null) {
    log(styleChanges, { beat: schedule.segmentStart + auto.switchedAt, mode: auto.mode });
  }
  mode = auto.mode;
  return auto.clipBeat(localBeat);
}

function frame(now: number) {
  requestAnimationFrame(frame);
  const workStart = performance.now();
  engine?.tick();
  const clock = engine?.clock;
  const bpm = clock?.bpm ?? 0;
  const beatPos = beatPosition();
  const current = library.current;
  const live = bpm > 0 && (clock?.drive ?? 0) > 0.5;

  matchEnergy(beatPos, bpm, live);
  shuffleStep(beatPos);
  if (current?.frames) {
    const timing = timingOf(current);
    clipTime = clipTimeFor(styledBeat(schedule.localBeat(beatPos), timing), timing, mode);
    canon.push(beatPos, current, clipTime);
    clipTimes = chorusTimes(layout.tiles.length, chorus.lag, beatPos, current, clipTime, canon, timing.firstBeat);
    if (current !== drawn.clip || clipTimes.some((t, k) => t !== drawn.times[k])) {
      const frames = current.frames;
      const { focus } = frames;
      const areas = layout.tiles.map((t, k) => ({
        ...t,
        sw: layout.sw,
        sx: focus && layout.sw < frames.width ? cropStart(focus, clipTimes[k], frames.fps, frames.width, layout.sw) : layout.sx,
      }));
      cropStarts = areas.map((a) => a.sx);
      shownFrame = drawFrameAt(g, frames, clipTimes[0], areas[0]);
      for (let k = 1; k < areas.length; k++) drawFrameAt(g, frames, clipTimes[k], areas[k]);
      drawn = { clip: current, times: clipTimes };
      upscaleStale = true;
    }
  }
  if (upscaler && upscale && upscaleStale) {
    upscaler.draw(canvas, upscale.width, upscale.height);
    upscaleStale = false;
  }

  setText(ui.bpm, live ? bpm.toFixed(1) : '--');
  setText(ui.speed, live && current ? `${speedRatio(bpm, timingOf(current)).toFixed(2)}×` : '--');
  ui.beat.classList.toggle('on', live && (clock?.phase ?? 1) < 0.15);
  const level = Math.round(engine?.level ?? 0);
  if (ui.level.value !== level) ui.level.value = level;

  recordStep();
  if (live && statusKind === 'hint') setStatus('');
  else if (!engine?.source && current && statusKind === 'none') setStatus(HINT_IDLE, 'hint');
  recordStats(now, performance.now() - workStart, live, bpm);
}

// ---------- debugging and tests ----------

/** The app's state as plain data: read by the browser tests, and handy in the console (`fred.snapshot()`). */
function snapshot() {
  const clock = engine?.clock;
  const current = library.current;
  const pos = beatPosition();
  return {
    bpm: clock?.bpm ?? 0,
    beat: clock?.position ?? 0,
    /** Audio-clock time `beat` refers to, to measure tempo independent of test timing. */
    beatTime: clock?.lastTime ?? 0,
    drive: clock?.drive ?? 0,
    confidence: engine?.lastEstimate?.confidence ?? 0,
    source: engine?.source?.kind ?? null,
    /** Where the sound is analysed: 'audio thread' (the worklet) or 'page' (fallback). */
    analysis: engine?.analysis ?? null,
    /** Beat phase (0..1) as the dancer shows it, and the source's playback position, read together. */
    phase: pos - Math.floor(pos),
    mediaTime: engine?.source?.mediaTime?.() ?? null,
    clip: current?.id ?? null,
    planned: library.planned?.id ?? null,
    frameCount: current?.frames?.frames.length ?? 0,
    /** Screen pixels the picture is drawn at through the upscaler, or null if the browser stretches the canvas. */
    upscaled: upscale,
    /** Size the clip on screen was decoded at. */
    frameSize: current?.frames ? { width: current.frames.width, height: current.frames.height } : null,
    /** How the clip on screen was decoded: 'webcodecs' or 'video'. */
    decodedVia: current?.frames?.via ?? null,
    frame: shownFrame,
    clipTime,
    timing: current ? timingOf(current) : null,
    chorus: { cols: grid.cols, rows: grid.rows, lag: chorus.lag },
    /** The panels: top-left cell and size (2 = a merged 2 × 2 block), in reading order. */
    mosaic: mosaic.map((p) => ({ ...p })),
    mosaicChanges: mosaicChanges.slice(),
    /** Where each dancer's crop starts in the frame (px), and whether it's following him yet. */
    cropStarts: cropStarts.slice(),
    following: !!current?.frames?.focus,
    /** Each dancer's clip time, the leader's first. */
    clipTimes: clipTimes.slice(),
    canvas: { width: canvas.width, height: canvas.height },
    style,
    mode,
    /** How far the music is below its loud parts (Auto rocks when this is high). */
    quietness: Math.round(engine?.energy.quietness ?? 0),
    /** The kind of clip the music wants: 'calm', 'lively' or null (any). */
    energy: energyWanted,
    styleChanges: styleChanges.slice(),
    switches: switches.slice(),
    sections: sections.slice(),
    decoded: library.decoded().map((c) => c.id),
    /** Memory held by decoded frames, in MB. */
    decodedMB: Math.round(library.decodedBytes() / 1e6),
    status: { text: ui.status.textContent ?? '', kind: statusKind },
    /** Seconds recorded so far, or null when not recording. */
    recording: recording ? Math.floor(recording.seconds) : null,
    /** How long (s) the recorded music is held back, to match a negative sync offset. */
    recordingDelay: engine?.recordingDelay ?? 0,
    stats: stats.summary(performance.now()),
  };
}
export type FredState = ReturnType<typeof snapshot>;

/** Tiny 16×12 greyscale thumbnails of frames of the clip on screen: lets tests compare decoders. */
function thumbnails(indexes: number[]): number[][] {
  const set = library.current?.frames;
  if (!set) return [];
  const c = document.createElement('canvas');
  c.width = 16;
  c.height = 12;
  const x = c.getContext('2d', { willReadFrequently: true })!;
  return indexes.map((i) => {
    x.drawImage(set.frames[i], 0, 0, 16, 12);
    const rgba = x.getImageData(0, 0, 16, 12).data;
    return Array.from({ length: 16 * 12 }, (_, k) => rgba[k * 4]);
  });
}
export type FredDebug = { snapshot: typeof snapshot; thumbnails: typeof thumbnails };
(window as unknown as { fred: FredDebug }).fred = { snapshot, thumbnails };

// ---------- start ----------

async function start() {
  try {
    await loadClipList();
  } catch (err) {
    setStatus(`Couldn't load the list of clips (${(err as Error).message}). Check your connection and reload the page.`);
    return;
  }
  // The clip from a link (?clip=<id>, which also turns shuffle off) or from last time.
  const wanted = initial.clip ? library.clips.get(initial.clip) : undefined;
  ui.shuffle.checked = initial.shuffle;
  requestAnimationFrame(frame);
  const first = wanted ?? library.clips.values().next().value;
  if (first) {
    ui.clip.value = first.id;
    await choose(first); // decode the first clip before the next one, so it appears as soon as possible
  }
  if (ui.shuffle.checked) library.setShuffling(true);
  remember(); // tidy the address: e.g. a clip the list doesn't have any more is dropped
}

start();
