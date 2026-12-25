/**
 * Remembers your choices between visits (in this browser), and turns them into
 * a link that opens the page set up the same way.
 *
 * A link holds only what differs from the defaults, so the plain address means
 * "as I left it" and a link with settings means "exactly this": anything it
 * leaves out is the default. The sync offset is only remembered, never shared:
 * it depends on the device's own audio delay. A link to a clip turns shuffle
 * off (unless it says otherwise), so that clip stays on screen.
 */

export interface Settings {
  /** The clip on screen; in a link only with shuffle off. */
  clip: string | null;
  style: string;
  /** The chorus line: one of CHORUSES' ids. */
  dancers: string;
  shuffle: boolean;
  /** Bars per clip when shuffling. */
  bars: number;
  offsetMs: number;
}

/** The allowed values: anything else in a link or in storage is ignored. */
export interface Choices {
  styles: string[];
  dancers: string[];
  bars: number[];
}

export const DEFAULT_SETTINGS: Settings = { clip: null, style: 'auto', dancers: '1', shuffle: true, bars: 8, offsetMs: 0 };

const STORAGE_KEY = 'fred-dastaire:settings';
const LINK_KEYS = ['clip', 'style', 'dancers', 'shuffle'];
const OFFSET_LIMIT = 300;

/** Keep only valid settings. */
function valid(raw: Partial<Record<keyof Settings, unknown>>, choices: Choices): Partial<Settings> {
  const out: Partial<Settings> = {};
  if (typeof raw.clip === 'string' && raw.clip) out.clip = raw.clip;
  if (typeof raw.style === 'string' && choices.styles.includes(raw.style)) out.style = raw.style;
  if (typeof raw.dancers === 'string' && choices.dancers.includes(raw.dancers)) out.dancers = raw.dancers;
  if (typeof raw.shuffle === 'boolean') out.shuffle = raw.shuffle;
  if (typeof raw.bars === 'number' && choices.bars.includes(raw.bars)) out.bars = raw.bars;
  if (typeof raw.offsetMs === 'number' && Math.abs(raw.offsetMs) <= OFFSET_LIMIT) out.offsetMs = Math.round(raw.offsetMs);
  return out;
}

/** The set-up a link asks for, or null if it has no settings (then use what's remembered). */
export function fromLink(search: string, choices: Choices): Partial<Settings> | null {
  const q = new URLSearchParams(search);
  if (!LINK_KEYS.some((k) => q.has(k))) return null;
  const shuffle = q.get('shuffle');
  const bars = Number(shuffle);
  const s = valid(
    {
      clip: q.get('clip'),
      style: q.get('style'),
      dancers: q.get('dancers'),
      // "shuffle=4" shuffles every 4 bars; "shuffle=off" doesn't; a clip on its own means off.
      shuffle: shuffle === null ? (q.has('clip') ? false : undefined) : shuffle !== 'off',
      bars: shuffle !== null && shuffle !== 'off' ? bars : undefined,
    },
    choices,
  );
  // Everything the link leaves out is the default (apart from the offset, which isn't shared).
  const { offsetMs: _, ...defaults } = DEFAULT_SETTINGS;
  return { ...defaults, ...s };
}

/** The query string for a link to these settings: only what differs from the defaults. */
export function toLink(s: Settings): string {
  const q = new URLSearchParams();
  if (!s.shuffle && s.clip) q.set('clip', s.clip); // (shuffle off is implied)
  if (s.style !== DEFAULT_SETTINGS.style) q.set('style', s.style);
  if (s.dancers !== DEFAULT_SETTINGS.dancers) q.set('dancers', s.dancers);
  if (!s.shuffle && !s.clip) q.set('shuffle', 'off');
  else if (s.shuffle && s.bars !== DEFAULT_SETTINGS.bars) q.set('shuffle', String(s.bars));
  const query = q.toString();
  return query ? `?${query}` : '';
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** What was remembered last time (storage may be missing or full, e.g. in private browsing: then nothing). */
export function loadSettings(store: Store | null, choices: Choices): Partial<Settings> {
  try {
    const raw = JSON.parse(store?.getItem(STORAGE_KEY) ?? '{}');
    return raw && typeof raw === 'object' ? valid(raw, choices) : {};
  } catch {
    return {};
  }
}

export function saveSettings(store: Store | null, s: Settings): void {
  try {
    store?.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // Can't remember (private browsing, or storage full): the page still works.
  }
}

/**
 * The settings to start with: a link's set-up if it has one, otherwise what was
 * remembered, over the defaults. The offset is always the remembered one.
 */
export function startingSettings(search: string, store: Store | null, choices: Choices): Settings {
  const saved = loadSettings(store, choices);
  const link = fromLink(search, choices);
  return { ...DEFAULT_SETTINGS, ...saved, ...link, offsetMs: saved.offsetMs ?? DEFAULT_SETTINGS.offsetMs };
}
