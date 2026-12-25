/**
 * Numbers for testing a long session on a real device: how smoothly the page
 * draws, how steady the tempo is, and how much memory the clips hold, now and
 * every few minutes, so a slow decline (a phone getting hot, memory creeping
 * up) shows in one screenshot.
 *
 * It is fed once per animation frame. Times are in milliseconds (as
 * requestAnimationFrame gives them).
 */

/** What the page reads each frame. */
export interface StatsReading {
  /** A music source is connected. */
  listening: boolean;
  /** The dancer is following a tempo. */
  live: boolean;
  bpm: number;
  /** Memory held by decoded clips, and how many. */
  clipsMB: number;
  clips: number;
  /** The page's JavaScript memory, where the browser says (Chrome does; Safari doesn't). */
  heapMB: number | null;
}

/** A few minutes of the session. */
export interface Period {
  /** Average frame rate, ignoring time the page was hidden. */
  fps: number;
  /** Most memory held by clips. */
  clipsMB: number;
  /** Average tempo while following one (0 if none). */
  bpm: number;
}

export interface StatsSummary {
  sessionSec: number;
  listeningSec: number;
  bpm: number;
  live: boolean;
  /** Tempo range over the last few minutes of following one. */
  bpmRange: [number, number] | null;
  /** Times the dancer lost the beat while music was connected. */
  beatLost: number;
  /** Frame rate over the last second. */
  fps: number;
  /** Share of frames missed (the screen refreshed but the page hadn't drawn). */
  droppedShare: number;
  /** Pauses long enough to see (over 100 ms), and the longest. */
  stalls: number;
  worstStallMs: number;
  /** Time spent on each frame's work over the last second: average and most. */
  workMs: number;
  maxWorkMs: number;
  clipsMB: number;
  clips: number;
  heapMB: number | null;
  /** Every PERIOD_SEC, oldest first: the last is still running. */
  periods: Period[];
}

export const PERIOD_SEC = 300;
/** Longer than this between frames is a stall you'd see; longer than PAUSE_MS, the page was hidden or asleep. */
const STALL_MS = 100;
const PAUSE_MS = 1000;
/** How far back the tempo range looks. */
export const RANGE_SEC = 300;
/** Seconds after the dancer starts following a tempo (or picks the beat up again) while it settles, left out of the tempo
 *  range and averages: the clock takes a few seconds to home in (141 to 145 BPM on the demo track). */
export const SETTLE_SEC = 5;
const MAX_PERIODS = 24;

interface PeriodTally {
  activeMs: number;
  frames: number;
  clipsMB: number;
  bpmSum: number;
  bpmCount: number;
}

const tally = (): PeriodTally => ({ activeMs: 0, frames: 0, clipsMB: 0, bpmSum: 0, bpmCount: 0 });

export class SessionStats {
  private last: number;
  private listeningMs = 0;
  private wasLive = false;
  private liveSince = 0;
  private beatLost = 0;
  private frames = 0;
  private dropped = 0;
  private stalls = 0;
  private worstStall = 0;
  /** The screen's refresh interval, measured each second (null until then: no frames count as dropped). */
  private refresh: number | null = null;
  /** This second's frame intervals and work, and the last full second's results. */
  private second: { intervals: number[]; work: number[]; start: number };
  private fps = 0;
  private workMs = 0;
  private maxWorkMs = 0;
  /** One tempo per second while following one (once settled), for the range. */
  private tempos: { t: number; bpm: number }[] = [];
  private periods: PeriodTally[] = [tally()];
  /** The index of the oldest period kept (older ones are dropped after MAX_PERIODS). */
  private firstPeriod = 0;
  private reading: StatsReading = { listening: false, live: false, bpm: 0, clipsMB: 0, clips: 0, heapMB: null };

  constructor(private readonly start: number) {
    this.last = start;
    this.second = { intervals: [], work: [], start };
  }

  /** Count one animation frame at `now`, which took `workMs` of the page's own work. */
  frame(now: number, workMs: number, r: StatsReading): void {
    const dt = now - this.last;
    this.last = now;
    this.reading = r;
    const awake = dt > 0 && dt <= PAUSE_MS;

    if (awake) {
      this.frames++;
      if (this.refresh) this.dropped += Math.max(0, Math.round(dt / this.refresh) - 1);
      if (dt > STALL_MS) {
        this.stalls++;
        this.worstStall = Math.max(this.worstStall, dt);
      }
      if (r.listening) this.listeningMs += dt;
      this.second.intervals.push(dt);
    }
    this.second.work.push(workMs);
    if (now - this.second.start >= 1000) this.closeSecond(now);

    // The beat is lost when the dancer stops following a tempo while there's still music.
    if (this.wasLive && !r.live && r.listening) this.beatLost++;
    if (r.live && !this.wasLive) this.liveSince = now;
    this.wasLive = r.live;
    const settled = r.live && now - this.liveSince >= SETTLE_SEC * 1000;
    if (settled) {
      const lastTempo = this.tempos.at(-1);
      if (!lastTempo || now - lastTempo.t >= 1000) this.tempos.push({ t: now, bpm: r.bpm });
      while (this.tempos[0].t < now - RANGE_SEC * 1000) this.tempos.shift();
    }

    const index = Math.floor((now - this.start) / (PERIOD_SEC * 1000));
    while (this.firstPeriod + this.periods.length <= index) this.periods.push(tally());
    if (this.periods.length > MAX_PERIODS) {
      this.firstPeriod += this.periods.length - MAX_PERIODS;
      this.periods.splice(0, this.periods.length - MAX_PERIODS);
    }
    const p = this.periods.at(-1)!;
    if (awake) {
      p.activeMs += dt;
      p.frames++;
    }
    p.clipsMB = Math.max(p.clipsMB, r.clipsMB);
    if (settled) {
      p.bpmSum += r.bpm;
      p.bpmCount++;
    }
  }

  private closeSecond(now: number) {
    const { intervals, work } = this.second;
    if (intervals.length >= 5) {
      // The screen's refresh interval: nearly the shortest gap between frames (a few may come early).
      const sorted = intervals.slice().sort((a, b) => a - b);
      this.refresh = sorted[Math.floor(sorted.length * 0.1)];
    }
    const total = intervals.reduce((a, b) => a + b, 0);
    this.fps = total > 0 ? (intervals.length * 1000) / total : 0;
    this.workMs = work.length ? work.reduce((a, b) => a + b, 0) / work.length : 0;
    this.maxWorkMs = Math.max(0, ...work);
    this.second = { intervals: [], work: [], start: now };
  }

  summary(now: number): StatsSummary {
    const r = this.reading;
    const bpms = this.tempos.map((x) => x.bpm);
    return {
      sessionSec: (now - this.start) / 1000,
      listeningSec: this.listeningMs / 1000,
      bpm: r.bpm,
      live: r.live,
      bpmRange: bpms.length ? [Math.min(...bpms), Math.max(...bpms)] : null,
      beatLost: this.beatLost,
      fps: this.fps,
      droppedShare: this.frames ? this.dropped / (this.frames + this.dropped) : 0,
      stalls: this.stalls,
      worstStallMs: this.worstStall,
      workMs: this.workMs,
      maxWorkMs: this.maxWorkMs,
      clipsMB: r.clipsMB,
      clips: r.clips,
      heapMB: r.heapMB,
      periods: this.periods.map((p) => ({
        fps: p.activeMs > 0 ? (p.frames * 1000) / p.activeMs : 0,
        clipsMB: p.clipsMB,
        bpm: p.bpmCount ? p.bpmSum / p.bpmCount : 0,
      })),
    };
  }
}

/** "1:02:03" or "2:03". */
export function duration(sec: number): string {
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/**
 * The overlay's lines, short enough for a phone held upright. `audio` describes the music: its source
 * and where it's analysed. The tempo range covers the last RANGE_SEC.
 */
export function statsLines(s: StatsSummary, audio: string): string[] {
  const range = s.bpmRange ? ` · range ${s.bpmRange[0].toFixed(1)}–${s.bpmRange[1].toFixed(1)}` : '';
  const heap = s.heapMB === null ? '' : ` · page ${Math.round(s.heapMB)} MB`;
  const periods = s.periods;
  return [
    `Session ${duration(s.sessionSec)} · music ${duration(s.listeningSec)} · ${audio}`,
    `Tempo ${s.live ? s.bpm.toFixed(1) : '--'}${range} · beat lost ${s.beatLost}×`,
    `Frames ${Math.round(s.fps)} fps · dropped ${(s.droppedShare * 100).toFixed(1)}% · stalls ${s.stalls}` +
      (s.stalls ? ` (worst ${Math.round(s.worstStallMs)} ms)` : ''),
    `Work ${s.workMs.toFixed(1)} ms a frame (most ${s.maxWorkMs.toFixed(1)})`,
    `Memory: clips ${Math.round(s.clipsMB)} MB (${s.clips})${heap}`,
    `Every ${PERIOD_SEC / 60} min: fps ${periods.map((p) => Math.round(p.fps)).join(' ')}`,
    `  clips MB ${periods.map((p) => Math.round(p.clipsMB)).join(' ')}`,
    `  BPM ${periods.map((p) => (p.bpm ? Math.round(p.bpm) : '--')).join(' ')}`,
  ];
}
