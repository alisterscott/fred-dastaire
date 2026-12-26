# Fred D'Astaire

A web page that plays a vintage dance clip and keeps it in time with whatever music is playing. The clip scrubs forwards and backwards and speeds up or slows down to match the beat.

## Running it locally

```sh
npm install
npm run dev        # http://localhost:5173
```

Pick a music source:

- **Demo track**: plays a royalty-free swing track that comes with the site, on a loop. The quickest way to see it working, on any device.
- **Microphone**: hold your laptop or phone near the speakers. Nearer is better, but it copes with a small speaker across a quiet room. (There's no sensitivity setting: the beat is found from how sharply the sound rises, in decibels, so turning the volume up or down changes little; noise and echo matter more.)
- **Tab / system audio**: play SoundCloud, YouTube or Spotify in another tab, press the button, choose that tab and turn on *Share tab audio*. This works in Chrome and Edge on desktop. Windows can share all system audio.
- **Audio file**: plays a local file through the page.

The tempo is found by listening: it settles within a few seconds and then holds on to it, so a fill or a break doesn't make the dancer suddenly go twice as fast or half as fast. A new song takes over after a few seconds of its tempo winning, or straight away after a pause of a few seconds between songs. Some songs can fairly be heard at two tempos (a fast song at half its listed tempo, say), and the dancer may follow either.

On a phone, use the demo track, the microphone or an audio file (phones can't share tab audio, so that button is disabled). The screen stays on while music is connected.

The bottom of the page shows which version is running. Browsers may keep the previous version for up to 10 minutes after a deploy; when a newer one is out, a reload button appears there.

Then, optionally:

- **Shuffle clips** (on by default, every 8 bars) cuts to a different clip every 2, 4, 8 or 16 bars, exactly on the bar line, with each clip starting from its first beat. The metronome test clip is never shuffled in. Clips match the music's energy: in quiet passages the shuffle picks from the calmer half of the clips, and when the music is loud from the livelier half (judged as *Auto* style judges it, so calm clips arrive as the dancer starts rocking). Each clip is planned a cut ahead so it can decode in time, so a change in the music shows from the next cut but one; with cuts of 4 bars or more, a change early in a cut is in time for the next. It also cuts where the music moves into a new section (the band coming in, a breakdown, a new instrument taking the tune), about a beat after it begins, and carries on its regular cuts from there, so they follow the song's phrases. It notices a clear change in the sound's make-up from bass to treble, not a gradual one; songs whose sections differ only subtly may get few such cuts, and it waits 4 bars after one before looking for the next. A new section less than a bar after the last cut, or before the next clip has finished loading, carries on without a cut.
- **Style** sets how each clip plays. *Auto* (the default) dances straight through (ping-pong) while the music is loud, and rocks gently back and forth in quiet passages: about 6 dB below the song's loud parts, judged against the song itself so the volume doesn't matter. It changes only on a bar line, carrying on from the frame on screen, and takes a few seconds to notice a change. The fixed styles are *Loop* (forwards, then back to the start), *Ping-pong* (forwards to the end, then backwards) and *Rock back and forth* (on every beat, drifting slowly on through the clip). Styles apply to every clip, but Loop and Ping-pong only differ once a clip reaches its end, so with short shuffle cuts you may only notice Rock.
- **Dancers** makes a chorus line, either in step or *a beat apart*, where each dancer copies the one before a beat later, so every move ripples along the line (across, then down). After a shuffle cut they join in one by one. *3* puts three side by side; *Fill the screen* picks a grid of 4 to 8 to suit the screen in full screen (2 across and 4 down on a phone held upright, 4 by 2 on its side), and shows 3 by 2 on the page. With shuffle on, every other cut merges a 2 by 2 block of the grid into one big dancer (two blocks where they fit), in a different place each time. To keep the big panels sharp, *Fill the screen* decodes clips at their full 640 px (about 290 MB per clip held in memory, against 165 MB at the usual 480 px; devices that report 4 GB of memory or less use 360 px throughout). After switching to it, clips are sharper from the next one on.
- **Full screen** (or press **F**, or double-click the picture) hides all the controls. Press **Esc** or double-click to come back. On a phone held upright, a single dancer fills the screen: it shows an upright slice of the film that follows him, like a phone video. (On wider screens the whole frame shows, so his feet are never cut off.) Chorus panels, which show the middle of the frame, follow their dancer too. In full screen the picture is drawn at the screen's own resolution and gently sharpened (where the browser supports WebGL), and clips decode at their full 640 px, as for *Fill the screen*, from the next clip on.
- **Record** (on a computer) records the dancing and the music as they happen; press it again to stop, and the video downloads (`fred-dastaire-<date>-<time>.mp4`; WebM in Firefox). A negative sync offset (for slow speakers, which the recording doesn't go through) holds the recorded music back to match the dancer. It's 1280 × 720 at most, letterboxed when clips of other shapes come along, and stops by itself after 10 minutes. With the microphone it records what the microphone hears. Phones and tablets don't offer it: they're already short of memory, and saving a file there is awkward.

Your choices (clip, style, dancers, shuffle and the sync offset) are remembered in your browser for next time. The address bar always holds a link to the set-up, listing only what differs from the defaults, e.g. `?style=rock&dancers=fill-canon&shuffle=4`; **Share link** shares it (the share sheet on phones; copied on computers). A link opens exactly its set-up, whatever was remembered, while the plain address opens the page as you left it. A link to a clip (`?clip=<id>`) turns shuffle off unless it says otherwise. The sync offset is never shared, as it depends on each device's audio delay; nor are your own videos, which only exist on your device. Music never starts by itself: browsers need a tap.

### Testing a long session on a phone

Add `#stats` to the address (e.g. `https://alisterscott.github.io/fred-dastaire/#stats`) to show numbers over the picture; remove it to hide them. They're collected from the moment the page opens, so leave it dancing for half an hour or more and take a screenshot:

- **Session / music**: how long the page has been open, and how long music has been connected. Then the music source and where it's analysed (*audio thread*, or *page* if the worklet couldn't load). The audio's state shows only when something is wrong (e.g. *suspended* after a phone call).
- **Tempo**: now, and its range over the last 5 minutes (a steady song should stay within a BPM or so). The range and the 5-minute averages leave out the first 5 seconds each time the dancer starts following, while the tempo homes in. *Beat lost* counts the times the dancer stopped following the music while it was still connected.
- **Frames**: frame rate over the last second (60, or 30 in iPhone Low Power Mode), the share of screen refreshes the page missed, and *stalls*: pauses over 100 ms you'd notice. Time with the page hidden isn't counted.
- **Work**: the page's own time spent on each frame, on average and at most, over the last second.
- **Memory**: held by decoded clips, and the page's JavaScript memory where the browser reports it (Chrome does; Safari doesn't).
- **Every 5 min**: frame rate, clip memory and tempo for each 5 minutes, oldest first, for slow trends: a phone getting hot drops its frame rate, and a leak makes memory creep up.

## How it works

```
audio source ─► AudioWorklet ─► BeatSignals ─► TempoTracker ─► BeatClock ─► choreography ─► frame on canvas
  (demo/mic/     (spectrum on     (onsets: in    (BPM + phase)   (smooth beat   (beat → clip     (pre-decoded,
   tab/file)      audio thread)    bands, and                      position)      time)            cross-faded)
                                   bass-weighted)
```

| File | Role |
| --- | --- |
| [src/audio/sources.ts](src/audio/sources.ts) | Demo-track, mic, tab-audio and file inputs |
| [src/audio/soundWorklet.ts](src/audio/soundWorklet.ts), [analysis.ts](src/audio/analysis.ts), [spectrum.ts](src/audio/spectrum.ts) | Analyse every sample on the browser's audio thread, which keeps going when the page is busy: a spectrum every ~16 ms (computed as an AnalyserNode does), its onset strength, level, power and profile (the level in 7 bands up to ~12 kHz), each with its audio-clock time. The page picks them up each animation frame, so a stalling phone can't make it miss beats. (Where the worklet can't load, the page reads an AnalyserNode instead.) |
| [src/audio/onset.ts](src/audio/onset.ts) | Turns each spectrum frame into two onset strengths: how much whole bands rose, for finding the tempo (room noise through a microphone averages out over a band), and a bin-by-bin one weighted towards the kick drum, for where the beats fall |
| [src/audio/engine.ts](src/audio/engine.ts) | Connects the source to the analysis, and feeds its results to the tempo tracker, beat clock and Auto style |
| [src/sync/tempo.ts](src/sync/tempo.ts) | Finds BPM (autocorrelation, checked against twice the beat length, and holding on to the last tempo unless another keeps winning) and where the beats fall (comb filter) |
| [src/sync/beatClock.ts](src/sync/beatClock.ts) | Smooth beat counter that never jumps backwards and eases to a stop in silence |
| [src/sync/choreo.ts](src/sync/choreo.ts) | Maps beat position to clip time: Loop, Ping-pong, Rock |
| [src/sync/chorus.ts](src/sync/chorus.ts) | Chorus line: lays out the dancers in a row or a grid that fits the screen, merges 2 × 2 blocks into big panels at shuffle cuts, and remembers the leader's moves so followers can copy them a beat later |
| [src/sync/autoStyle.ts](src/sync/autoStyle.ts) | Auto style: measures loudness against the song's loud parts, and switches between Ping-pong and Rock on bar lines |
| [src/sync/shuffle.ts](src/sync/shuffle.ts) | When to cut to another clip (on bar lines) and which one (never the same twice) |
| [src/sync/sections.ts](src/sync/sections.ts) | Finds where the music moves into a new section: a beat whose sound profile stands out from the beats before it, measured against how much they varied |
| [src/sync/energyMatch.ts](src/sync/energyMatch.ts) | Clips that match the music's energy: whether it wants calm or lively clips now, and which half of the clips each is in |
| [src/video/focus.ts](src/video/focus.ts) | Finds the dancer in each frame (where the movement is, from small greyscale thumbnails, ignoring camera pans and grain, smoothed like a camera operator), so crops can follow him |
| [src/video/upscale.ts](src/video/upscale.ts) | In full screen, draws the picture at up to twice the screen's CSS pixels with WebGL, enlarging with a Catmull-Rom filter and a gentle unsharp mask kept within the nearest film pixels' range (no halos), instead of the browser's soft stretching |
| [src/video/frames.ts](src/video/frames.ts) | Decodes a clip into memory once, because `<video>` can't play backwards or seek every frame. Downloads it first, then decodes with WebCodecs, or a `<video>` element where WebCodecs isn't available |
| [src/video/webcodecs.ts](src/video/webcodecs.ts) | Decodes an MP4 with WebCodecs: several times faster than seeking a `<video>`, and unaffected by iPhone Low Power or Low Data Mode, which won't load a video until it's tapped. It feeds the decoder a few frames at a time, pausing between, so preparing the next clip in the background doesn't stall the dancing (fed all at once, Safari stalled for up to half a second at every cut) |
| [src/video/mp4.ts](src/video/mp4.ts) | A small MP4 reader: finds the H.264 frames for WebCodecs |
| [src/clips/library.ts](src/clips/library.ts) | The clip list: decodes clips, keeps only the current and next in memory, skips clips that fail to load |
| [src/ui/fullscreen.ts](src/ui/fullscreen.ts) | Full-screen mode |
| [src/ui/recorder.ts](src/ui/recorder.ts) | Records the dancing and the music to a video file with `MediaRecorder` (MP4 where the browser can, WebM where not), copying the picture into a canvas of a fixed size |
| [src/ui/settings.ts](src/ui/settings.ts) | Remembers settings between visits, and turns them into links and back |
| [src/ui/stats.ts](src/ui/stats.ts) | Session stats for testing on a device (`#stats`): frame rate, dropped frames, stalls, tempo steadiness and memory, with 5-minute trends |
| [src/main.ts](src/main.ts) | Wires it all to the page. `fred.snapshot()` in the console (and the tests) shows the app's state |

The key idea is that one music beat always advances the clip by one beat of the *dancer's* tempo. A clip's tempo and first beat are set in [public/clips/clips.json](public/clips/clips.json) and can be adjusted live under *Fine-tuning*.

## Adding a clip

1. Download a public-domain film into `source-video/`. Git ignores that folder.
2. Cut a short, silent clip from it:
   ```sh
   scripts/make-clip.sh source-video/film.mp4 00:41:10 12 my-dance
   ```
   This writes an MP4 (H.264) and a WebM (VP9) copy. List the MP4 first in `clips.json`: it decodes fastest, especially in Safari, and the WebM is the fallback for browsers without H.264. Add `bw` at the end to turn a colour film black and white; a test checks every clip is black and white, for a consistent look.
3. Measure the dancer's tempo and first beat from the film's own soundtrack, using the same beat detector as the app:
   ```sh
   npm run clip-tempo -- source-video/film.mp4 00:41:10 12
   # {"bpm":100,"firstBeat":0.381,"confidence":0.44}
   ```
   Try a few neighbouring start times. If the tempo drifts, the band is speeding up, and a shorter clip will sync more tightly.
4. Add an entry to `public/clips/clips.json` with that `bpm` and `firstBeat`, then rate how lively each clip is (how much of the picture moves in one beat of the dance, found as the app finds the dancer), for the shuffle to match clips to the music's energy:
   ```sh
   npm run clip-energy   # writes "energy" into clips.json; run it again if you change a clip's bpm
   ```
   Check the order it prints looks right: the calmer half of the clips is shown in quiet passages, the livelier half when the music is loud. Fine-tune them in the app if needed. Link to a specific clip with `?clip=<id>` (shuffle then starts off, so that clip stays on screen). Give an entry `"shuffle": false` to keep it out of the shuffle, and `"group": "<heading>"` to list it under a heading in the clip menu.

The current clips are each cut from a single unbroken camera take, so scrubbing never jumps across a cut. They come from two public-domain films on the Internet Archive:

- [*Second Chorus*](https://archive.org/details/second-chorus-1940_202501) (1940): the Astaire–Goddard swing duet (three clips from one long take, ~97–100 BPM), Astaire dancing for Goddard in the rehearsal room (100 BPM), and his solo with the orchestra (two clips; the band speeds up from ~115 to ~127 BPM).
- [*Royal Wedding*](https://archive.org/details/royal-wedding-1951) (1951), converted from colour to black and white to match: two clips each of "Every Night at Seven" with Jane Powell (~140 BPM), the gym dance (with the hat-stand at 77 BPM, checked by eye: his steps match the music best at this tempo; and with the exercise machine at 82 BPM), dancing on the ceiling (120 BPM, and climbing up the wall at 141 BPM) and the vaudeville duet with Powell (127 and 124 BPM), and one of "I Left My Hat in Haiti" (132 BPM).

To find more: `ffmpeg -i film.mp4 -vf "select='gt(scene,0.2)',showinfo" -f null -` lists the camera cuts, so you can pick a stretch inside one take (check the clip again afterwards: a cut can hide below the threshold). Measure `clip-tempo` over its first and last 6 seconds too: if they differ by more than a BPM or two, the band is drifting and another stretch will sync better.

The demo track is ["Hillbilly Swing"](https://incompetech.com/music/royalty-free/mp3-royaltyfree/Hillbilly%20Swing.mp3) by Kevin MacLeod ([incompetech.com](https://incompetech.com)), licensed under [Creative Commons: By Attribution 4.0](https://creativecommons.org/licenses/by/4.0/), re-encoded at 128 kbps without its cover art (`public/audio/hillbilly-swing.mp3`). It was picked from eleven of his swing and jazz tracks because the tempo tracker locks on to its 145 BPM within seconds and holds it; the page credits it while it plays.

The placeholder **Metronome** clip (a ball that lands on every beat at 120 BPM) comes from `npm run fixtures`. It's useful for checking sync by eye.

## Tests

```sh
npm test           # unit tests (Vitest): tempo, beat clock, choreography, onsets
npm run test:e2e   # browser tests (Playwright) against the production build
npm run typecheck  # TypeScript checks for the app, tests and scripts
npm run test:all   # all of the above, plus the build
```

The end-to-end tests feed generated click tracks (100 and 120 BPM) into Chrome as a fake microphone and as a file. They check that the page finds the tempo, that the dancer's beats line up with the music's beats (within 0.1 beat), and that it stops when the music stops.

### Tuning the beat tracking on real music

Click tracks are easy; real songs are where a beat tracker goes wrong. `npm run tempo-score` follows 28 tracks of swing, funk, dub, ska, electronic, rock and metal (75–178 BPM, by Kevin MacLeod, [incompetech.com](https://incompetech.com), CC BY 4.0) exactly as the app does, and scores how well the dancer keeps time. It plays them straight, and as a phone would hear them through a speaker: a Bluetooth speaker nearby (*near*), a phone or laptop's own speaker (*tinny*), and across a noisy room (*far*). Run it before and after changing [onset.ts](src/audio/onset.ts), [tempo.ts](src/sync/tempo.ts) or [beatClock.ts](src/sync/beatClock.ts), and compare:

```sh
npm run tempo-score                                     # every track, every room (about 3 minutes the first time)
npm run tempo-score -- --rooms clean,far --style swing --detail   # some of them, with a row per track
npm run tempo-score -- --tempo '{"challengeSec":2}'     # try other tracker (or --clock) options
```

For each room it gives:

- **Right tempo**: the share of the time on the listed tempo, or double or half it (either looks right when dancing), and exactly on it.
- **Flips**: jumps in the tempo followed (fewer is steadier).
- **Off the beat**: tracks where the dancer's beats fall between the bass hits rather than on them, with how clearly (-1: exactly between; near 0: no clear relation).

The tracks download into `tempo-tracks/` (ignored by git) the first time, and each room's spectra are cached there (about 550 MB in all), so later runs take seconds. After changing the spectrum itself, add `--fresh`. As of December 2026 it scores:

| Room | Right tempo (exactly) | Flips | Off the beat |
|---|---|---|---|
| clean | 89% (73%) | 113 | Fuzzball Parade (-0.01) |
| near | 90% (74%) | 111 | 4 tracks, all near 0 but Smooth Lovin (-0.09) |
| tinny | 87% (73%) | 128 | 3 tracks, all near 0 but Smooth Lovin (-0.07) |
| far | 88% (73%) | 114 | Awesome Call (-0.02) |

*Funin and Sunin* is never "found": the tracker hears 108 BPM all the way through, and its listing of 120 may be wrong.

## Deploying

The site is fully static. [.github/workflows/ci.yml](.github/workflows/ci.yml) runs all tests on every push and pull request, and deploys `main` to GitHub Pages when they pass. To turn it on, push to GitHub and set **Settings → Pages → Source** to **GitHub Actions**.

Browsers only allow microphone and tab-audio capture on HTTPS or `localhost`, and GitHub Pages provides HTTPS.
