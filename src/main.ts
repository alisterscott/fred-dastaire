import { AudioEngine } from './audio/engine';
import { openFile, openMic, openTabAudio, type AudioSource } from './audio/sources';
import { MODES, clipTimeFor, speedRatio, type ClipTiming, type Mode } from './sync/choreo';
import { disposeFrames, drawFrameAt, extractFirstPlayable, type FrameSet } from './video/frames';

interface ClipEntry {
  id: string;
  title: string;
  /** One URL, or several formats to try in order (e.g. WebM then MP4). */
  src: string | string[];
  bpm: number;
  firstBeat: number;
  credit?: string;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const canvas = $<HTMLCanvasElement>('screen');
const g = canvas.getContext('2d')!;
const ui = {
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
  mode: $<HTMLSelectElement>('mode'),
  clipBpm: $<HTMLInputElement>('clip-bpm'),
  clipFirstBeat: $<HTMLInputElement>('clip-first-beat'),
  offset: $<HTMLInputElement>('offset'),
  offsetOut: $<HTMLOutputElement>('offset-out'),
  credit: $('credit'),
};

let engine: AudioEngine | null = null;
let frames: FrameSet | null = null;
let clips: ClipEntry[] = [];
let timing: ClipTiming = { duration: 1, bpm: 120, firstBeat: 0 };
let mode: Mode = 'pingpong';
let offsetSec = 0;
let shownFrame = -1;
let clipTime = 0;

/** State exposed for automated tests and for poking at in the console. */
const debug = {
  get bpm() {
    return engine?.clock.bpm ?? 0;
  },
  get beat() {
    return engine?.clock.position ?? 0;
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
    const clock = engine?.clock;
    const pos = (clock?.position ?? 0) + (offsetSec * (clock?.bpm ?? 0) * (clock?.drive ?? 0)) / 60;
    return { phase: pos - Math.floor(pos), mediaTime: engine?.source?.mediaTime?.() ?? null };
  },
  get frameCount() {
    return frames?.frames.length ?? 0;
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
    return { ...timing };
  },
};
(window as unknown as { fred: typeof debug }).fred = debug;

const IDLE_HINT = 'Choose a music source below to start the dancing.';

function setStatus(msg: string) {
  ui.status.textContent = msg;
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

// ---------- clips ----------

async function loadClip(srcs: string[], bpm: number, firstBeat: number, credit = '') {
  ui.loading.hidden = false;
  ui.loadingPct.textContent = '0%';
  try {
    const set = await extractFirstPlayable(srcs, {
      onProgress: (f) => (ui.loadingPct.textContent = `${Math.round(f * 100)}%`),
    });
    if (frames) disposeFrames(frames);
    frames = set;
    canvas.width = set.width;
    canvas.height = set.height;
    timing = { duration: set.duration, bpm, firstBeat };
    ui.clipBpm.value = String(bpm);
    ui.clipFirstBeat.value = String(firstBeat);
    ui.credit.innerHTML = credit;
  } catch (err) {
    setStatus((err as Error).message);
  } finally {
    ui.loading.hidden = true;
  }
}

async function loadClipList() {
  const res = await fetch(new URL('clips/clips.json', document.baseURI));
  clips = await res.json();
  ui.clip.replaceChildren(...clips.map((c) => new Option(c.title, c.id)));
}

function selectClip(id: string) {
  const c = clips.find((x) => x.id === id);
  if (!c) return;
  const srcs = (Array.isArray(c.src) ? c.src : [c.src]).map((s) => new URL(s, document.baseURI).href);
  loadClip(srcs, c.bpm, c.firstBeat, c.credit);
}

ui.clip.addEventListener('change', () => selectClip(ui.clip.value));
ui.clipFile.addEventListener('change', () => {
  const file = ui.clipFile.files?.[0];
  if (!file) return;
  ui.clip.append(new Option(file.name, 'custom', true, true));
  loadClip([URL.createObjectURL(file)], 120, 0, 'Your own video. Set its tempo under Fine-tuning.');
  ui.clipFile.value = '';
});

// ---------- tuning ----------

ui.mode.replaceChildren(...MODES.map((m) => new Option(m.label, m.id, m.id === mode, m.id === mode)));
ui.mode.addEventListener('change', () => (mode = ui.mode.value as Mode));
ui.clipBpm.addEventListener('input', () => {
  const v = parseFloat(ui.clipBpm.value);
  if (v >= 40 && v <= 240) timing = { ...timing, bpm: v };
});
ui.clipFirstBeat.addEventListener('input', () => {
  const v = parseFloat(ui.clipFirstBeat.value);
  if (v >= 0 && v < timing.duration) timing = { ...timing, firstBeat: v };
});
ui.offset.addEventListener('input', () => {
  offsetSec = parseInt(ui.offset.value, 10) / 1000;
  ui.offsetOut.textContent = `${ui.offset.value} ms`;
});

// ---------- render loop ----------

function frame() {
  requestAnimationFrame(frame);
  engine?.tick();
  const clock = engine?.clock;
  const bpm = clock?.bpm ?? 0;
  const beatPos = (clock?.position ?? 0) + (offsetSec * bpm * (clock?.drive ?? 0)) / 60;

  if (frames) {
    clipTime = clipTimeFor(beatPos, timing, mode);
    shownFrame = drawFrameAt(g, frames, clipTime);
  }

  const live = bpm > 0 && (clock?.drive ?? 0) > 0.5;
  ui.bpm.textContent = live ? bpm.toFixed(1) : '--';
  ui.speed.textContent = live ? `${speedRatio(bpm, timing).toFixed(2)}×` : '--';
  ui.beat.classList.toggle('on', live && (clock?.phase ?? 1) < 0.15);
  ui.level.value = engine?.level ?? 0;
  if (live && (ui.status.textContent === 'Listening for the beat…' || ui.status.textContent === IDLE_HINT)) setStatus('');
  if (!engine?.source && frames && !ui.status.textContent) setStatus(IDLE_HINT);
}

async function start() {
  await loadClipList();
  // ?clip=<id> picks a clip (used by the tests, and handy for sharing a link).
  const wanted = new URLSearchParams(location.search).get('clip');
  const first = clips.find((c) => c.id === wanted) ?? clips[0];
  if (first) {
    ui.clip.value = first.id;
    selectClip(first.id);
  }
  requestAnimationFrame(frame);
}

start();
