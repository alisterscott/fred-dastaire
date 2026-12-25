/**
 * Chorus line: several copies of the dancer in a row or a grid, either in step
 * or each a beat behind the one before (a canon, rippling along the line in
 * reading order: across, then down).
 *
 * In a canon each dancer copies exactly what the leader did a beat earlier, so
 * style changes and slow-downs ripple along the line too. After a cut to a new
 * clip, dancers hold its first pose until the leader's moves reach them.
 */

export interface Grid {
  cols: number;
  rows: number;
}

export interface Chorus {
  id: string;
  label: string;
  /** A fixed grid, or 'fill': as many as fit the screen's shape in full screen. */
  grid: Grid | 'fill';
  /** Beats each dancer is behind the one before (0 = in step). */
  lag: number;
}

export const CHORUSES: Chorus[] = [
  { id: '1', label: '1', grid: { cols: 1, rows: 1 }, lag: 0 },
  { id: '3', label: '3 in step', grid: { cols: 3, rows: 1 }, lag: 0 },
  { id: '3-canon', label: '3, a beat apart', grid: { cols: 3, rows: 1 }, lag: 1 },
  { id: 'fill', label: 'Fill the screen, in step', grid: 'fill', lag: 0 },
  { id: 'fill-canon', label: 'Fill the screen, a beat apart', grid: 'fill', lag: 1 },
];

/** "Fill the screen" outside full screen, where the picture has no fixed shape: a preview of the look. */
export const PAGE_FILL_GRID: Grid = { cols: 3, rows: 2 };
/** How many dancers "Fill the screen" may use. */
const FILL_MIN = 4;
const FILL_MAX = 8;

/** With more than one dancer, each copy shows the middle of the frame (keeping both partners of a duet), so the dancers are bigger. */
const CROP = 0.75;
/** Dark gap between copies, as a share of the frame width: just enough to read as separate panels. */
const GAP = 0.01;

/** A panel of the grid: its top-left cell, and its size in cells (1, or 2 for a 2 × 2 block). */
export interface Panel {
  col: number;
  row: number;
  span: 1 | 2;
}

/** How a grid's cells are grouped into panels, in reading order (one dancer per panel). */
export type Mosaic = Panel[];

/** Every cell its own panel. */
export function singles({ cols, rows }: Grid): Mosaic {
  const panels: Mosaic = [];
  for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) panels.push({ col, row, span: 1 });
  return panels;
}

/** Group a grid's cells into panels: these 2 × 2 blocks, and every other cell alone. In reading order of top-left corners. */
function mosaicWith(grid: Grid, blocks: { col: number; row: number }[]): Mosaic {
  const inBlock = (col: number, row: number) => blocks.some((b) => col - b.col >= 0 && col - b.col < 2 && row - b.row >= 0 && row - b.row < 2);
  const panels: Mosaic = [...blocks.map((b) => ({ ...b, span: 2 as const })), ...singles(grid).filter((p) => !inBlock(p.col, p.row))];
  return panels.sort((a, b) => a.row - b.row || a.col - b.col);
}

/** Every way to merge one 2 × 2 block, or two that don't overlap, into a bigger panel. */
export function mergedMosaics(grid: Grid): Mosaic[] {
  const blocks: { col: number; row: number }[] = [];
  for (let row = 0; row + 1 < grid.rows; row++) for (let col = 0; col + 1 < grid.cols; col++) blocks.push({ col, row });
  const result = blocks.map((b) => mosaicWith(grid, [b]));
  for (let i = 0; i < blocks.length; i++) {
    for (let j = i + 1; j < blocks.length; j++) {
      const [a, b] = [blocks[i], blocks[j]];
      if (Math.abs(a.col - b.col) >= 2 || Math.abs(a.row - b.row) >= 2) result.push(mosaicWith(grid, [a, b]));
    }
  }
  return result;
}

export const mosaicKey = (m: Mosaic) => m.map((p) => `${p.col},${p.row},${p.span}`).join(' ');
export const isMerged = (m: Mosaic) => m.some((p) => p.span > 1);

/**
 * The layout for the next clip: after individual panels, a merged layout at
 * random (not the same one as last time, if there's a choice); after a merged
 * one, individual panels again.
 */
export function nextMosaic(grid: Grid, current: Mosaic, lastMerged: Mosaic | null, rand: () => number = Math.random): Mosaic {
  if (isMerged(current)) return singles(grid);
  const options = mergedMosaics(grid);
  const fresh = options.length > 1 && lastMerged ? options.filter((m) => mosaicKey(m) !== mosaicKey(lastMerged)) : options;
  return fresh.length ? fresh[Math.floor(rand() * fresh.length)] : singles(grid);
}

export interface ChorusLayout {
  /** Canvas size. */
  width: number;
  height: number;
  /** Part of each frame to show: from sx (when not following the dancer), sw pixels wide (full height). */
  sx: number;
  sw: number;
  /** Where each dancer goes on the canvas, and how big, in reading order. */
  tiles: { dx: number; dy: number; dw: number; dh: number }[];
}

/**
 * Canvas size, and where each dancer goes. A single dancer on a screen narrower
 * than the film (a phone held upright, in full screen: pass its aspect) shows an
 * upright slice of the frame that fills it; the slice follows the dancer.
 */
export function chorusLayout(
  frameWidth: number,
  frameHeight: number,
  grid: Grid,
  mosaic: Mosaic = singles(grid),
  screenAspect: number | null = null,
): ChorusLayout {
  const { cols, rows } = grid;
  if (cols * rows <= 1) {
    const sw = screenAspect !== null && screenAspect < frameWidth / frameHeight ? Math.round(frameHeight * screenAspect) : frameWidth;
    return { width: sw, height: frameHeight, sx: Math.round((frameWidth - sw) / 2), sw, tiles: [{ dx: 0, dy: 0, dw: sw, dh: frameHeight }] };
  }
  const sw = Math.round(frameWidth * CROP);
  const gap = Math.max(1, Math.round(frameWidth * GAP));
  return {
    width: cols * sw + (cols - 1) * gap,
    height: rows * frameHeight + (rows - 1) * gap,
    sx: Math.round((frameWidth - sw) / 2),
    sw,
    // A 2 × 2 panel also covers the gaps between its cells.
    tiles: mosaic.map((p) => ({
      dx: p.col * (sw + gap),
      dy: p.row * (frameHeight + gap),
      dw: p.span * sw + (p.span - 1) * gap,
      dh: p.span * frameHeight + (p.span - 1) * gap,
    })),
  };
}

/**
 * The grid of 4 to 8 dancers whose shape best fills a screen of this aspect
 * (width / height): e.g. 2 across and 4 down on a phone held upright, 4 by 2 on
 * its side. Ties go to fewer, bigger dancers.
 */
export function fitGrid(screenAspect: number, frameWidth: number, frameHeight: number): Grid {
  let best: Grid = PAGE_FILL_GRID;
  let bestFill = -1;
  for (let count = FILL_MIN; count <= FILL_MAX; count++) {
    for (let cols = 1; cols <= count; cols++) {
      if (count % cols) continue;
      const grid = { cols, rows: count / cols };
      const l = chorusLayout(frameWidth, frameHeight, grid);
      const aspect = l.width / l.height;
      const fill = Math.min(aspect / screenAspect, screenAspect / aspect); // share of the screen the picture covers
      if (fill > bestFill + 1e-9) {
        best = grid;
        bestFill = fill;
      }
    }
  }
  return best;
}

/** The grid to use: a fixed one, or for "Fill the screen" one that fits the screen (null outside full screen). */
export function gridFor(chorus: Chorus, screenAspect: number | null, frameWidth: number, frameHeight: number): Grid {
  if (chorus.grid !== 'fill') return chorus.grid;
  return screenAspect === null ? PAGE_FILL_GRID : fitGrid(screenAspect, frameWidth, frameHeight);
}

/** What the leader showed, by beat: so followers can show the same a beat or more later. */
export class Canon<Clip> {
  private history: { beat: number; clip: Clip; time: number }[] = [];

  constructor(private keepBeats = 2 * FILL_MAX) {}

  /** Record the leader's clip time at this beat position (call every frame). */
  push(beat: number, clip: Clip, time: number): void {
    const h = this.history;
    while (h.length && h[h.length - 1].beat > beat) h.pop(); // beat went back (sync offset moved)
    h.push({ beat, clip, time });
    while (h.length > 2 && h[1].beat < beat - this.keepBeats) h.shift();
  }

  /** The leader's clip time at an earlier beat, or null if that was before this clip started (or isn't remembered). */
  timeAt(beat: number, clip: Clip): number | null {
    const h = this.history;
    if (!h.length || beat < h[0].beat) return null;
    for (let i = h.length - 1; i >= 0; i--) {
      if (h[i].beat <= beat) return h[i].clip === clip ? h[i].time : null;
    }
    return null;
  }
}

/** Each dancer's clip time: the leader's now, followers' from the leader's past (or `hold` until their turn). */
export function chorusTimes<Clip>(count: number, lag: number, beat: number, clip: Clip, leaderTime: number, canon: Canon<Clip>, hold: number): number[] {
  return Array.from({ length: count }, (_, k) => (k === 0 || lag === 0 ? leaderTime : (canon.timeAt(beat - k * lag, clip) ?? hold)));
}
