/**
 * The tracks the tempo tracker is tuned on: Kevin MacLeod's music from incompetech.com
 * (Creative Commons: By Attribution 4.0), with the tempo the catalogue lists for each.
 * They're downloaded when the bench first runs, not kept in git.
 */

export interface Track {
  name: string;
  /** Tempo as listed in the catalogue. */
  bpm: number;
  /** swing: swing and jazz, like the films' music. mix: funk, dub, ska, electronic, rock and metal. */
  style: 'swing' | 'mix';
}

const swing: [string, number][] = [
  ['Awesome Call', 154],
  ['Dispersion Relation', 103],
  ['Fuzzball Parade', 98],
  ['George Street Shuffle', 153],
  ['Hep Cats', 90],
  ['Hillbilly Swing', 145], // the demo track
  ['Hot Swing', 144],
  ['No Good Layabout', 124],
  ['Opportunity Walks', 156],
  ['Porch Swing Days - faster', 130],
  ['Sidewalk Shade', 128],
];

const mix: [string, number][] = [
  ['Smooth Lovin', 75],
  ['Vicious', 80],
  ['Chillin Hard', 80],
  ['Pyro Flow', 84],
  ['RetroFuture Clean', 91],
  ['Funky Boxstep', 95],
  ['Basic Implosion', 95],
  ['Sunday Dub', 102],
  ['Loopster', 108],
  ['Blue Ska', 110],
  ['Funin and Sunin', 120], // (the tracker hears 108 throughout: the listing may be wrong)
  ['Realizer', 125],
  ['Breakdown', 140],
  ['Metalmania', 150],
  ['Surf Shimmy', 170],
  ['Boogie Party', 178],
  ['Pump', 164],
];

export const TRACKS: Track[] = [
  ...swing.map(([name, bpm]): Track => ({ name, bpm, style: 'swing' })),
  ...mix.map(([name, bpm]): Track => ({ name, bpm, style: 'mix' })),
];

export function trackUrl(track: Track): string {
  return `https://incompetech.com/music/royalty-free/mp3-royaltyfree/${encodeURIComponent(track.name)}.mp3`;
}
