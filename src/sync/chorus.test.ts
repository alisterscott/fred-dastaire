import { describe, expect, it } from 'vitest';
import {
  CHORUSES,
  Canon,
  PAGE_FILL_GRID,
  chorusLayout,
  chorusTimes,
  fitGrid,
  gridFor,
  isMerged,
  mergedMosaics,
  mosaicKey,
  nextMosaic,
  singles,
  type Grid,
  type Mosaic,
} from './chorus';
import { rng } from '../test/synth';

const chorus = (id: string) => CHORUSES.find((c) => c.id === id)!;

describe('chorusLayout', () => {
  it('shows a lone dancer as the whole frame', () => {
    expect(chorusLayout(480, 357, { cols: 1, rows: 1 })).toEqual({ width: 480, height: 357, sx: 0, sw: 480, tiles: [{ dx: 0, dy: 0, dw: 480, dh: 357 }] });
  });

  it('fills a screen narrower than the film with an upright slice of the frame, one dancer only', () => {
    const upright = chorusLayout(640, 476, { cols: 1, rows: 1 }, undefined, 390 / 844);
    expect(upright).toMatchObject({ width: 220, height: 476, sw: 220, sx: 210 }); // starts centred; it follows him once found
    expect(upright.tiles).toEqual([{ dx: 0, dy: 0, dw: 220, dh: 476 }]);
    // A wider screen keeps the whole frame (filling it would cut off his feet).
    expect(chorusLayout(640, 476, { cols: 1, rows: 1 }, undefined, 16 / 9)).toMatchObject({ width: 640, sw: 640, sx: 0 });
    // Chorus lines keep their panels.
    expect(chorusLayout(640, 476, { cols: 3, rows: 1 }, undefined, 390 / 844).sw).toBe(480);
  });

  it('enlarges a merged 2 × 2 panel over its four cells and the gaps between them', () => {
    // a b b
    // c b b
    const mosaic: Mosaic = [
      { col: 0, row: 0, span: 1 },
      { col: 1, row: 0, span: 2 },
      { col: 0, row: 1, span: 1 },
    ];
    const l = chorusLayout(480, 357, { cols: 3, rows: 2 }, mosaic);
    expect(l.tiles).toEqual([
      { dx: 0, dy: 0, dw: 360, dh: 357 },
      { dx: 365, dy: 0, dw: 725, dh: 719 },
      { dx: 0, dy: 362, dw: 360, dh: 357 },
    ]);
    expect([l.width, l.height]).toEqual([1090, 719]); // the canvas doesn't change size
  });

  it('lines dancers up side by side, each the middle of the frame, with thin gaps', () => {
    const l = chorusLayout(480, 357, { cols: 3, rows: 1 });
    expect(l.sw).toBe(360); // the middle three quarters
    expect(l.sx).toBe(60);
    expect(l.height).toBe(357);
    expect(l.tiles.map((t) => t.dx)).toEqual([0, 365, 730]); // 5 px gaps
    expect(l.width).toBe(3 * 360 + 2 * 5);
  });

  it('fills a grid in reading order: across, then down', () => {
    const l = chorusLayout(480, 357, { cols: 3, rows: 2 });
    expect(l.tiles.map(({ dx, dy }) => ({ dx, dy }))).toEqual([
      { dx: 0, dy: 0 },
      { dx: 365, dy: 0 },
      { dx: 730, dy: 0 },
      { dx: 0, dy: 362 },
      { dx: 365, dy: 362 },
      { dx: 730, dy: 362 },
    ]);
    expect([l.width, l.height]).toEqual([1090, 2 * 357 + 5]);
  });
});

describe('fitGrid', () => {
  // Our clips decode at 480 × 357; each copy is then about square.
  const fit = (w: number, h: number) => fitGrid(w / h, 480, 357);

  it('stacks dancers 2 across and 4 down on a phone held upright', () => {
    expect(fit(390, 844)).toEqual({ cols: 2, rows: 4 });
  });

  it('puts 4 across and 2 down on a phone on its side', () => {
    expect(fit(844, 390)).toEqual({ cols: 4, rows: 2 });
  });

  it('fits laptop and tablet screens', () => {
    expect(fit(1920, 1080)).toEqual({ cols: 4, rows: 2 });
    expect(fit(1024, 1024)).toEqual({ cols: 2, rows: 2 });
    expect(fit(768, 1024)).toEqual({ cols: 2, rows: 3 });
  });

  it('always uses 4 to 8 dancers', () => {
    for (const aspect of [0.2, 0.5, 1, 2, 5]) {
      const { cols, rows } = fitGrid(aspect, 480, 357);
      expect(cols * rows).toBeGreaterThanOrEqual(4);
      expect(cols * rows).toBeLessThanOrEqual(8);
    }
  });
});

describe('gridFor', () => {
  const fill = CHORUSES.find((c) => c.grid === 'fill')!;

  it('uses a fixed grid as it is', () => {
    expect(gridFor(chorus('3-canon'), 2, 480, 357)).toEqual({ cols: 3, rows: 1 });
  });

  it('fits "Fill the screen" to the screen in full screen, and shows 3 by 2 on the page', () => {
    expect(gridFor(fill, 390 / 844, 480, 357)).toEqual({ cols: 2, rows: 4 });
    expect(gridFor(fill, null, 480, 357)).toEqual(PAGE_FILL_GRID);
    expect(PAGE_FILL_GRID).toEqual({ cols: 3, rows: 2 });
  });
});

describe('mosaics', () => {
  /** Draw a mosaic as letters, a panel per letter in reading order: e.g. "abb/cbb". */
  function picture(grid: Grid, mosaic: Mosaic): string {
    const cells = Array.from({ length: grid.rows }, () => Array<string>(grid.cols).fill('?'));
    mosaic.forEach((p, i) => {
      for (let r = 0; r < p.span; r++) for (let c = 0; c < p.span; c++) cells[p.row + r][p.col + c] = 'abcdefgh'[i];
    });
    return cells.map((row) => row.join('')).join('/');
  }

  it('offers a big panel on the left or right of a 3 × 2 grid', () => {
    const grid = { cols: 3, rows: 2 };
    expect(mergedMosaics(grid).map((m) => picture(grid, m))).toEqual(['aab/aac', 'abb/cbb']);
  });

  it('offers three positions, or two big panels, on a phone held upright (2 × 4)', () => {
    const grid = { cols: 2, rows: 4 };
    expect(mergedMosaics(grid).map((m) => picture(grid, m))).toEqual(['aa/aa/bc/de', 'ab/cc/cc/de', 'ab/cd/ee/ee', 'aa/aa/bb/bb']);
  });

  it('offers two big panels side by side on a phone on its side (4 × 2)', () => {
    const grid = { cols: 4, rows: 2 };
    expect(mergedMosaics(grid).map((m) => picture(grid, m))).toContain('aabb/aabb');
  });

  it('has nothing to merge in a single row', () => {
    expect(mergedMosaics({ cols: 3, rows: 1 })).toEqual([]);
    expect(nextMosaic({ cols: 3, rows: 1 }, singles({ cols: 3, rows: 1 }), null)).toEqual(singles({ cols: 3, rows: 1 }));
  });

  it('always covers every cell exactly once', () => {
    for (const grid of [
      { cols: 3, rows: 2 },
      { cols: 2, rows: 4 },
      { cols: 4, rows: 2 },
      { cols: 2, rows: 2 },
    ]) {
      for (const m of [singles(grid), ...mergedMosaics(grid)]) {
        expect(picture(grid, m), mosaicKey(m)).not.toContain('?');
        expect(m.reduce((cells, p) => cells + p.span * p.span, 0)).toBe(grid.cols * grid.rows);
      }
    }
  });

  it('alternates individual and merged panels, never the same merged layout twice running', () => {
    const grid = { cols: 2, rows: 4 };
    const rand = rng(7);
    let mosaic = singles(grid);
    let lastMerged: Mosaic | null = null;
    const seen = new Set<string>();
    for (let cut = 0; cut < 40; cut++) {
      const next = nextMosaic(grid, mosaic, lastMerged, rand);
      expect(isMerged(next)).toBe(!isMerged(mosaic));
      if (isMerged(next)) {
        if (lastMerged) expect(mosaicKey(next)).not.toBe(mosaicKey(lastMerged));
        lastMerged = next;
        seen.add(mosaicKey(next));
      }
      mosaic = next;
    }
    expect(seen.size).toBe(mergedMosaics(grid).length); // every position comes up
  });
});

describe('Canon', () => {
  it("gives the leader's clip time from a beat ago", () => {
    const canon = new Canon<string>();
    for (let b = 0; b <= 4; b += 0.25) canon.push(b, 'duet', b * 0.5);
    expect(canon.timeAt(3, 'duet')).toBe(1.5);
    expect(canon.timeAt(3.1, 'duet')).toBe(1.5); // the latest moment at or before
  });

  it('knows nothing from before the clip started, or from another clip', () => {
    const canon = new Canon<string>();
    canon.push(10, 'duet', 0);
    canon.push(11, 'duet', 0.5);
    expect(canon.timeAt(9, 'duet')).toBeNull();
    canon.push(12, 'solo', 0); // a cut
    canon.push(13, 'solo', 0.5);
    expect(canon.timeAt(11.5, 'solo')).toBeNull(); // the follower is still back in the old clip
    expect(canon.timeAt(12.5, 'solo')).toBe(0);
  });

  it('forgets beats long past, so it stays small', () => {
    const canon = new Canon<string>(4);
    for (let b = 0; b <= 100; b += 0.1) canon.push(b, 'duet', b);
    expect(canon.timeAt(50, 'duet')).toBeNull();
    expect(canon.timeAt(97, 'duet')).toBeCloseTo(97, 5);
  });

  it('copes with the beat going back a little (the sync offset slider)', () => {
    const canon = new Canon<string>();
    canon.push(1, 'duet', 1);
    canon.push(2, 'duet', 2);
    canon.push(1.5, 'duet', 1.5);
    expect(canon.timeAt(1.9, 'duet')).toBe(1.5);
  });
});

describe('chorusTimes', () => {
  it('has everyone in step when there is no lag', () => {
    expect(chorusTimes(5, 0, 10, 'duet', 3.2, new Canon<string>(), 0)).toEqual([3.2, 3.2, 3.2, 3.2, 3.2]);
  });

  it('has each dancer a beat behind the one on their left, holding the first pose until their turn', () => {
    const canon = new Canon<string>();
    for (let b = 0; b <= 1.5; b += 0.25) canon.push(b, 'duet', 0.2 + b * 0.5);
    // At beat 1.5: the second dancer shows beat 0.5, the third hasn't started.
    expect(chorusTimes(3, 1, 1.5, 'duet', 0.95, canon, 0.2)).toEqual([0.95, 0.45, 0.2]);
  });
});
