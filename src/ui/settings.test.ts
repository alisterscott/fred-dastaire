import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, fromLink, loadSettings, saveSettings, startingSettings, toLink, type Settings } from './settings';

const choices = { styles: ['auto', 'loop', 'pingpong', 'rock'], dancers: ['1', '3', '3-canon', 'fill', 'fill-canon'], bars: [2, 4, 8, 16] };

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
}

const settings = (s: Partial<Settings>): Settings => ({ ...DEFAULT_SETTINGS, ...s });

describe('links', () => {
  it('leave defaults out, so the default set-up is the plain address', () => {
    expect(toLink(DEFAULT_SETTINGS)).toBe('');
    expect(toLink(settings({ style: 'rock', dancers: 'fill-canon', bars: 4 }))).toBe('?style=rock&dancers=fill-canon&shuffle=4');
  });

  it('name the clip only with shuffle off (which a clip implies)', () => {
    expect(toLink(settings({ clip: 'duet-1' }))).toBe(''); // shuffling: the clip changes anyway
    expect(toLink(settings({ clip: 'duet-1', shuffle: false }))).toBe('?clip=duet-1');
    expect(toLink(settings({ clip: null, shuffle: false }))).toBe('?shuffle=off'); // e.g. your own video
  });

  it('open exactly the set-up they were made from (the offset stays on each device)', () => {
    const { offsetMs: _, ...defaults } = DEFAULT_SETTINGS;
    const roundTrip = (s: Partial<Settings>) => fromLink(toLink(settings(s)), choices);
    expect(roundTrip({ style: 'rock', dancers: 'fill-canon', bars: 4 })).toEqual({ ...defaults, style: 'rock', dancers: 'fill-canon', bars: 4 });
    expect(roundTrip({ clip: 'duet-1', shuffle: false, dancers: '3' })).toEqual({ ...defaults, clip: 'duet-1', shuffle: false, dancers: '3' });
    expect(roundTrip({ shuffle: false })).toEqual({ ...defaults, shuffle: false });
    expect(roundTrip({ bars: 16, style: 'loop', offsetMs: 50 })).toEqual({ ...defaults, bars: 16, style: 'loop' });
  });

  it('turn shuffle off for a clip on its own, as links to a clip always have', () => {
    expect(fromLink('?clip=metronome', choices)).toMatchObject({ clip: 'metronome', shuffle: false });
    expect(fromLink('?clip=metronome&shuffle=2', choices)).toMatchObject({ clip: 'metronome', shuffle: true, bars: 2 });
  });

  it("ignore values they can't use, and give null with no settings at all", () => {
    expect(fromLink('?style=moonwalk&dancers=99&shuffle=3', choices)).toMatchObject({ style: 'auto', dancers: '1', shuffle: true, bars: 8 });
    expect(fromLink('', choices)).toBeNull();
    expect(fromLink('?utm_source=chat', choices)).toBeNull();
  });
});

describe('remembering', () => {
  it('saves and loads settings', () => {
    const store = memoryStore();
    const s = settings({ clip: 'duet-2', style: 'rock', dancers: 'fill', shuffle: false, bars: 16, offsetMs: -40 });
    saveSettings(store, s);
    expect(loadSettings(store, choices)).toEqual(s);
  });

  it('ignores broken or out-of-date storage', () => {
    expect(loadSettings(memoryStore({ 'fred-dastaire:settings': 'not json' }), choices)).toEqual({});
    expect(loadSettings(memoryStore({ 'fred-dastaire:settings': '{"style":"tango","bars":3,"offsetMs":900,"dancers":"3"}' }), choices)).toEqual({ dancers: '3' });
    expect(loadSettings(null, choices)).toEqual({});
  });

  it("carries on when storage refuses (private browsing, or it's full)", () => {
    const refusing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); } };
    expect(() => saveSettings(refusing, DEFAULT_SETTINGS)).not.toThrow();
    expect(loadSettings(refusing, choices)).toEqual({});
  });
});

describe('starting settings', () => {
  const store = memoryStore();
  saveSettings(store, settings({ clip: 'duet-2', style: 'rock', dancers: 'fill', bars: 4, offsetMs: 60 }));

  it('are what was remembered, for the plain address', () => {
    expect(startingSettings('', store, choices)).toEqual(settings({ clip: 'duet-2', style: 'rock', dancers: 'fill', bars: 4, offsetMs: 60 }));
  });

  it("are exactly a link's set-up when it has one, keeping this device's offset", () => {
    expect(startingSettings('?dancers=3-canon', store, choices)).toEqual(settings({ dancers: '3-canon', offsetMs: 60 }));
  });

  it('are the defaults the first time', () => {
    expect(startingSettings('', memoryStore(), choices)).toEqual(DEFAULT_SETTINGS);
  });
});
