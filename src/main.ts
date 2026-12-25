import { AudioEngine } from './audio/engine';
import { openFile, openMic, openTabAudio, type AudioSource } from './audio/sources';
import { MODES, clipTimeFor, speedRatio, type ClipTiming, type Mode } from './sync/choreo';
import { Rotation, ShuffleSchedule } from './sync/shuffle';
import { disposeFrames, drawFrameAt, extractFirstPlayable, frameBytes, type FrameSet } from './video/frames';

interface ClipEntry {
  id: string;
  title: string;
  /** One URL, or several formats to try in order (e.g. WebM then MP4). */
  src: string | string[];
  bpm: number;
  firstBeat: number;
  credit?: string;
  /** Include in shuffle (default true). */
  shuffle?: boolean;
}

/** A clip in the library: its settings, plus its frames once decoded. */
interface Clip {
  id: string;
  title: string;
  srcs: string[];
  bpm: number;
  firstBeat: number;
  credit: string;
  shuffle: boolean;
  frames?: FrameSet;
  loading?: Promise<FrameSet | undefined>;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const canvas = $<HTMLCanvasElement>('screen');
const g = canvas.getContext('2d')!;
const ui = {
  stage: $('stage'),
  bpm: $<HTMLOutputElement>('bpm'),
  speed: $<HTMLOutputElement>('speed'),
  beat: $('beat'),
  level: $<HTMLMeterElement>('level'),
  status: $('status'),
  loading: $('loading'),
  loadingPct: $('loading-pct'),
  sourceLabel: $('source-label'),
  srcMic: $<HTMLButtonElement>('src-mic'),
  srcTab: $<HTMLButtonElement>('src-tab'),
  srcFile: $<HTMLInputElement>('src-file'),
  srcStop: $<HTMLButtonElement>('src-stop'),
  clip: $<HTMLSelectElement>('clip'),
  clipFile: $<HTMLInputElement>('clip-file'),
  shuffle: $<HTMLInputElement>('shuffle'),
  shuffleBars: $<HTMLSelectElement>('shuffle-bars'),
  mode: $<HTMLSelectElement>('mode'),
  clipBpm: $<HTMLInputElement>('clip-bpm'),
  clipFirstBeat: $<HTMLInputElement>('clip-first-beat'),
  offset: $<HTMLInputElement>('offset'),
  offsetOut: $<HTMLOutputElement>('offset-out'),
  fullscreen: $<HTMLButtonElement>('fullscreen'),
  credit: $('credit'),
};

let engine: AudioEngine | null = null;
const library = new Map<string, Clip>();
/** The clip on screen and the one planned next: the only two kept decoded. */
const rotation = new Rotation<Clip>();
let current: Clip | null = null;
/** A clip picked by hand that is still decoding: kept even though it isn't current yet. */
let choosing: Clip | null = null;
const schedule = new ShuffleSchedule(parseInt(ui.shuffleBars.value, 10));
let mode: Mode = 'pingpong';
let offsetSec = 0;
let shownFrame = -1;
let clipTime = 0;
let customCount = 0;
/** Clip switches made by shuffle: for tests and debugging. */
const switches: { beat: number; id: string }[] = [];

/** State exposed for automated tests and for poking at in the console. */
const debug = {
  get bpm() {
    return engine?.clock.bpm ?? 0;
  },
  get beat() {
    return engine?.clock.position ?? 0;
  },
  /** Beat position and audio-clock time read together, to measure tempo independent of test timing. */
  get beatAt() {
    return { beat: engine?.clock.position ?? 0, time: engine?.clock.lastTime ?? 0 };
  },
  get drive() {
    return engine?.clock.drive ?? 0;
  },
  get confidence() {
    return engine?.lastEstimate?.confidence ?? 0;
  },
  get source() {
    return engine?.source?.kind ?? null;
  },
  /** Beat phase (0..1) as the dancer shows it, and the source's playback position, read together. */
  get sync() {
    const pos = beatPosition();
    return { phase: pos - Math.floor(pos), mediaTime: engine?.source?.mediaTime?.() ?? null };
  },
  get clip() {
    return current?.id ?? null;
  },
  get frameCount() {
    return current?.frames?.frames.length ?? 0;
  },
  get frame() {
    return shownFrame;
  },
  get clipTime() {
    return clipTime;
  },
  get mode() {
    return mode;
  },
  get timing() {
    return current ? timingOf(current) : null;
  },
  get switches() {
    return switches.slice();
  },
  get decoded() {
    return [...library.values()].filter((c) => c.frames).map((c) => c.id);
  },
  /** Memory held by decoded frames, in MB. */
  get decodedMB() {
    let bytes = 0;
    for (const c of library.values()) if (c.frames) bytes += frameBytes(c.frames);
    return Math.round(bytes / 1e6);
  },
  get planned() {
    return rotation.planned?.id ?? null;
  },
};
(window as unknown as { fred: typeof debug }).fred = debug;

const IDLE_HINT = 'Choose a music source below to start the dancing.';

function setStatus(msg: string) {
  ui.status.textContent = msg;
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
    ui.sourceLabel.textContent = `Listening to: ${src.label}`;
    ui.srcStop.disabled = false;
    for (const b of [ui.srcMic, ui.srcTab]) b.setAttribute('aria-pressed', String(b === button));
    setStatus('Listening for the beat…');
  } catch (err) {
    const e = err as Error;
    setStatus(e.name === 'NotAllowedError' ? 'Permission was refused.' : e.message);
  }
}

ui.srcMic.addEventListener('click', () => connect(openMic, ui.srcMic));
ui.srcTab.addEventListener('click', () => connect(openTabAudio, ui.srcTab));
ui.srcFile.addEventListener('change', () => {
  const file = ui.srcFile.files?.[0];
  if (file) connect((ctx) => openFile(ctx, file));
  ui.srcFile.value = '';
});
ui.srcStop.addEventListener('click', () => {
  engine?.stop();
  ui.srcStop.disabled = true;
  ui.sourceLabel.textContent = 'No music connected.';
  for (const b of [ui.srcMic, ui.srcTab]) b.setAttribute('aria-pressed', 'false');
  setStatus(IDLE_HINT);
});

// ---------- clip library ----------

function timingOf(clip: Clip): ClipTiming {
  return { duration: clip.frames?.duration ?? 1, bpm: clip.bpm, firstBeat: clip.firstBeat };
}

function addClip(clip: Clip) {
  library.set(clip.id, clip);
  ui.clip.append(new Option(clip.title, clip.id));
  rotation.pool = shufflePool();
}

/**
 * Frame width to decode at. Every frame is held uncompressed (width × height × 4
 * bytes), so devices reporting little memory get smaller frames.
 */
const DECODE_WIDTH = ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) <= 4 ? 360 : 480;

/** Decode a clip's frames (reusing them if already decoded). */
function decode(clip: Clip, onProgress?: (f: number) => void): Promise<FrameSet | undefined> {
  if (clip.frames) return Promise.resolve(clip.frames);
  clip.loading ??= extractFirstPlayable(clip.srcs, { onProgress, maxWidth: DECODE_WIDTH })
    .then((set) => {
      clip.frames = set;
      return set;
    })
    .catch((err) => {
      setStatus((err as Error).message);
      return undefined;
    })
    .finally(() => {
      clip.loading = undefined;
      prune(); // it may no longer be wanted by the time it finished
    });
  return clip.loading;
}

/** Free the frames of every clip except the one on screen and the one planned next. */
function prune() {
  const keep = rotation.keep();
  if (choosing) keep.add(choosing);
  for (const clip of library.values()) {
    if (clip.frames && !keep.has(clip)) {
      disposeFrames(clip.frames);
      clip.frames = undefined;
    }
  }
}

/** After any change of plan: free what's not needed and start decoding what's next. */
function refreshPlan() {
  prune();
  if (rotation.planned) decode(rotation.planned);
}

/** Make `clip` the one on screen. Its frames must already be decoded. */
function show(clip: Clip) {
  if (!clip.frames) return;
  current = clip;
  canvas.width = clip.frames.width;
  canvas.height = clip.frames.height;
  ui.clip.value = clip.id;
  ui.clipBpm.value = String(clip.bpm);
  ui.clipFirstBeat.value = String(clip.firstBeat);
  ui.credit.innerHTML = clip.credit;
}

/** Pick a clip by hand: decode it (with a progress overlay) and start it from its first beat. */
async function choose(clip: Clip) {
  choosing = clip;
  if (!clip.frames) {
    ui.loading.hidden = false;
    ui.loadingPct.textContent = '0%';
    await decode(clip, (f) => (ui.loadingPct.textContent = `${Math.round(f * 100)}%`));
    ui.loading.hidden = true;
  }
  if (choosing !== clip) return; // another clip was picked while this one decoded
  choosing = null;
  if (!clip.frames) return;
  show(clip);
  schedule.restart(beatPosition());
  rotation.choose(clip, ui.shuffle.checked);
  refreshPlan();
}

function shufflePool(): Clip[] {
  return [...library.values()].filter((c) => c.shuffle);
}

async function loadClipList() {
  const res = await fetch(new URL('clips/clips.json', document.baseURI));
  const entries: ClipEntry[] = await res.json();
  for (const e of entries) {
    addClip({
      id: e.id,
      title: e.title,
      srcs: (Array.isArray(e.src) ? e.src : [e.src]).map((s) => new URL(s, document.baseURI).href),
      bpm: e.bpm,
      firstBeat: e.firstBeat,
      credit: e.credit ?? '',
      shuffle: e.shuffle ?? true,
    });
  }
}

ui.clip.addEventListener('change', () => {
  const clip = library.get(ui.clip.value);
  if (clip) choose(clip);
});
ui.clipFile.addEventListener('change', () => {
  const file = ui.clipFile.files?.[0];
  if (!file) return;
  const clip: Clip = {
    id: `custom-${++customCount}`,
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
  if (ui.shuffle.checked) schedule.restart(beatPosition());
  rotation.plan(ui.shuffle.checked);
  refreshPlan();
});
ui.shuffleBars.addEventListener('change', () => {
  schedule.barsPerClip = parseInt(ui.shuffleBars.value, 10);
});

/** At each segment boundary, cut to the planned clip if it has finished decoding. */
function shuffleStep(beatPos: number) {
  if (!ui.shuffle.checked || !schedule.advance(beatPos)) return;
  const next = rotation.advance((c) => !!c.frames);
  if (next) {
    show(next);
    switches.push({ beat: schedule.segmentStart, id: next.id });
    refreshPlan();
  }
}

// ---------- tuning ----------

ui.mode.replaceChildren(...MODES.map((m) => new Option(m.label, m.id, m.id === mode, m.id === mode)));
ui.mode.addEventListener('change', () => (mode = ui.mode.value as Mode));
ui.clipBpm.addEventListener('input', () => {
  const v = parseFloat(ui.clipBpm.value);
  if (current && v >= 40 && v <= 240) current.bpm = v;
});
ui.clipFirstBeat.addEventListener('input', () => {
  const v = parseFloat(ui.clipFirstBeat.value);
  if (current && v >= 0 && v < timingOf(current).duration) current.firstBeat = v;
});
ui.offset.addEventListener('input', () => {
  offsetSec = parseInt(ui.offset.value, 10) / 1000;
  ui.offsetOut.textContent = `${ui.offset.value} ms`;
});

// ---------- full screen ----------

let idleTimer = 0;
/** Set while we are leaving browser full screen ourselves, so that event isn't mistaken for the user pressing Esc. */
let exitingFullscreen = false;

const isImmersive = () => document.body.classList.contains('immersive');

function setImmersive(on: boolean) {
  if (on === isImmersive()) return;
  document.body.classList.toggle('immersive', on);
  ui.fullscreen.setAttribute('aria-pressed', String(on));
  if (on) {
    // Hide browser chrome too where allowed. Without the API (e.g. iPhone), the
    // page still fills the window.
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
    nudge();
  } else {
    leaveBrowserFullscreen();
    document.body.classList.remove('idle');
    clearTimeout(idleTimer);
  }
}

function leaveBrowserFullscreen() {
  if (!document.fullscreenElement) return;
  exitingFullscreen = true;
  document.exitFullscreen().catch(() => (exitingFullscreen = false));
}

/** Show the pointer, then hide it again after a couple of seconds of stillness. */
function nudge() {
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  if (isImmersive()) {
    idleTimer = window.setTimeout(() => document.body.classList.add('idle'), 2500);
  }
}

ui.fullscreen.addEventListener('click', () => setImmersive(true));
ui.stage.addEventListener('dblclick', () => setImmersive(!isImmersive()));
// Browser full screen changes arrive asynchronously, possibly after the user has
// already toggled again, so reconcile with the current state rather than toggling.
document.addEventListener('fullscreenchange', () => {
  if (document.fullscreenElement) {
    if (!isImmersive()) leaveBrowserFullscreen(); // left immersive before full screen kicked in
  } else if (exitingFullscreen) {
    exitingFullscreen = false; // our own exit
  } else {
    setImmersive(false); // the browser's own Esc / exit gesture
  }
});
document.addEventListener('mousemove', nudge);
document.addEventListener('keydown', (e) => {
  const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement;
  if (e.key === 'Escape') setImmersive(false);
  else if ((e.key === 'f' || e.key === 'F') && !typing && !e.metaKey && !e.ctrlKey) {
    setImmersive(!isImmersive());
  }
});

// ---------- render loop ----------

function frame() {
  requestAnimationFrame(frame);
  engine?.tick();
  const clock = engine?.clock;
  const bpm = clock?.bpm ?? 0;
  const beatPos = beatPosition();

  shuffleStep(beatPos);
  if (current?.frames) {
    clipTime = clipTimeFor(schedule.localBeat(beatPos), timingOf(current), mode);
    shownFrame = drawFrameAt(g, current.frames, clipTime);
  }

  const live = bpm > 0 && (clock?.drive ?? 0) > 0.5;
  ui.bpm.textContent = live ? bpm.toFixed(1) : '--';
  ui.speed.textContent = live && current ? `${speedRatio(bpm, timingOf(current)).toFixed(2)}×` : '--';
  ui.beat.classList.toggle('on', live && (clock?.phase ?? 1) < 0.15);
  ui.level.value = engine?.level ?? 0;
  if (live && (ui.status.textContent === 'Listening for the beat…' || ui.status.textContent === IDLE_HINT)) setStatus('');
  if (!engine?.source && current && !ui.status.textContent) setStatus(IDLE_HINT);
}

async function start() {
  await loadClipList();
  // ?clip=<id> picks a clip (used by the tests, and handy for sharing a link).
  const wanted = new URLSearchParams(location.search).get('clip');
  const first = library.get(wanted ?? '') ?? library.values().next().value;
  if (first) {
    ui.clip.value = first.id;
    choose(first);
  }
  requestAnimationFrame(frame);
}

start();
