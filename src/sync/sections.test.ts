import { describe, expect, it } from 'vitest';
import { HISTORY_BEATS, MIN_SECTION_BEATS, SectionDetector } from './sections';
import { rng } from '../test/synth';

const FRAMES_PER_BEAT = 30;
const BANDS = 7;

/**
 * Feed `beats` beats from beat `from`: each beat's sound is `profile(beat)` per band,
 * plus kick (even beats) or snare (odd beats) and some noise. Returns the new sections found.
 */
function play(d: SectionDetector, from: number, beats: number, profile: (beat: number) => number[], bpm = 120, rand = rng(7)): number[] {
  const found: number[] = [];
  for (let b = from; b < from + beats; b++) {
    const base = profile(b);
    for (let f = 0; f < FRAMES_PER_BEAT; f++) {
      const hit = f < 6 ? (b % 2 ? [0, 0, 10, 12, 8, 6, 4] : [20, 15, 4, 0, 0, 0, 0]) : new Array(BANDS).fill(0);
      const bands = base.map((v, i) => v + hit[i] + (rand() - 0.5) * 16);
      const s = d.push(b + f / FRAMES_PER_BEAT, bands, bpm);
      if (s !== null) found.push(s);
    }
  }
  return found;
}

const verse = () => [150, 130, 110, 90, 70, 50, 30];
const chorus = () => [160, 145, 135, 120, 95, 70, 45]; // the band comes in: louder mids and highs

describe('SectionDetector', () => {
  it('finds nothing in music that carries on the same', () => {
    const d = new SectionDetector();
    expect(play(d, 0, 200, verse)).toEqual([]);
  });

  it('finds the beat a new section begins on, once that beat has been heard', () => {
    const d = new SectionDetector();
    expect(play(d, 0, 40, verse)).toEqual([]);
    expect(play(d, 40, 1, chorus)).toEqual([]); // still hearing it
    expect(play(d, 41, 1, chorus)).toEqual([40]); // answered as the next beat starts
    expect(play(d, 42, 60, chorus)).toEqual([]); // then the chorus is the new normal
  });

  it('finds a quieter section too (a breakdown)', () => {
    const d = new SectionDetector();
    play(d, 0, 40, chorus);
    expect(play(d, 40, 10, verse)).toEqual([40]);
  });

  it("isn't fooled by music changing gradually (a crescendo)", () => {
    const d = new SectionDetector();
    expect(play(d, 0, 200, (b) => verse().map((v) => v + b * 0.25))).toEqual([]);
  });

  it(`waits ${MIN_SECTION_BEATS} beats before another section can begin`, () => {
    const d = new SectionDetector();
    play(d, 0, 40, verse);
    expect(play(d, 40, MIN_SECTION_BEATS - 4, chorus)).toEqual([40]);
    expect(play(d, 52, 1, verse)).toEqual([]); // a change too soon after: not a section
    const e = new SectionDetector();
    play(e, 0, 40, verse);
    expect(play(e, 40, MIN_SECTION_BEATS + 4, chorus)).toEqual([40]);
    expect(play(e, 60, 10, verse)).toEqual([60]); // the next section, after the wait
  });

  it(`needs ${HISTORY_BEATS} beats of music to compare with, after a tempo jump or a gap`, () => {
    const d = new SectionDetector();
    play(d, 0, 40, verse);
    expect(play(d, 40, 30, chorus, 60)).toEqual([]); // half time: different beats, so starting afresh
    const e = new SectionDetector();
    play(e, 0, 40, verse);
    expect(play(e, 45, 30, chorus)).toEqual([]); // a gap (the music stopped): starting afresh
  });

  it('counts a frame placed a hair behind the beat it is collecting in that beat, rather than starting afresh', () => {
    const d = new SectionDetector();
    play(d, 0, 40, verse);
    d.push(39.98, verse(), 120); // the clock nudged back across the beat line
    expect(play(d, 40, 2, chorus)).toEqual([40]);
  });
});
