/**
 * Audio inputs. Each returns a node to analyse plus a stop() to release it.
 *
 * - mic:    a microphone (point it at your speakers, or use a loopback device).
 * - tab:    Chrome/Edge screen-share with "Share tab audio" (e.g. a SoundCloud,
 *           YouTube or Spotify web tab). On Windows/ChromeOS you can share the whole
 *           system's audio.
 * - file:   a local audio file, played through the page.
 * - demo:   a royalty-free track that comes with the site, played through the page.
 */

export type SourceKind = 'mic' | 'tab' | 'file' | 'demo';

export interface AudioSource {
  kind: SourceKind;
  label: string;
  node: AudioNode;
  stop(): void;
  /** Playback position within the source, when known (files and the demo). */
  mediaTime?: () => number;
  /**
   * Called if the source ends by itself: the user clicks the browser's "Stop
   * sharing" bar, or the microphone is unplugged. Set by the caller.
   */
  onended?: () => void;
}

/** A source fed by live media tracks (mic or shared tab), which can end by themselves. */
function streamSource(ctx: AudioContext, kind: SourceKind, tracks: MediaStreamTrack[], fallbackLabel: string): AudioSource {
  const node = ctx.createMediaStreamSource(new MediaStream(tracks));
  // Not connected to the speakers: the music is already playing there (and a mic would feed back).
  const source: AudioSource = {
    kind,
    label: tracks[0]?.label || fallbackLabel,
    node,
    stop: () => {
      node.disconnect();
      tracks.forEach((t) => t.stop());
    },
  };
  tracks[0]?.addEventListener('ended', () => source.onended?.(), { once: true });
  return source;
}

export async function openMic(ctx: AudioContext): Promise<AudioSource> {
  const stream = await navigator.mediaDevices.getUserMedia({
    // Processing meant for voice calls flattens drum hits, so turn it off.
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  return streamSource(ctx, 'mic', stream.getAudioTracks(), 'Microphone');
}

export async function openTabAudio(ctx: AudioContext): Promise<AudioSource> {
  if (!navigator.mediaDevices.getDisplayMedia) {
    throw new Error('This browser cannot capture tab audio. Try Chrome or Edge on desktop.');
  }
  // (typeof: where CaptureController doesn't exist, the bare name would throw.)
  const controller = typeof CaptureController !== 'undefined' ? new CaptureController() : undefined;
  // Chrome requires video to be requested to offer audio sharing.
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true, controller });
  stayInFront(controller);
  const audio = stream.getAudioTracks();
  stream.getVideoTracks().forEach((t) => t.stop());
  if (audio.length === 0) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('No audio was shared. Pick a tab and tick "Share tab audio".');
  }
  return streamSource(ctx, 'tab', audio, 'Shared tab audio');
}

export async function openFile(ctx: AudioContext, file: File): Promise<AudioSource> {
  const url = URL.createObjectURL(file);
  return playThroughPage(ctx, 'file', url, file.name, () => URL.revokeObjectURL(url));
}

/** The demo track: "Hillbilly Swing" by Kevin MacLeod (incompetech.com), CC BY 4.0, which the tempo tracker follows well. */
export const DEMO_TRACK = {
  title: 'Hillbilly Swing',
  artist: 'Kevin MacLeod',
  url: 'audio/hillbilly-swing.mp3',
  /** Shown while it plays: the licence asks for a credit that's easy to find. */
  credit:
    '"Hillbilly Swing" by Kevin MacLeod (<a href="https://incompetech.com">incompetech.com</a>), ' +
    'licensed under <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>.',
};

export function openDemo(ctx: AudioContext, baseURI = document.baseURI): Promise<AudioSource> {
  return playThroughPage(ctx, 'demo', new URL(DEMO_TRACK.url, baseURI).href, `${DEMO_TRACK.title} (demo)`);
}

/** Play audio through the page, on a loop, so you hear it and the tempo tracker gets it too. */
async function playThroughPage(ctx: AudioContext, kind: SourceKind, url: string, label: string, cleanup = () => {}): Promise<AudioSource> {
  const el = new Audio(url);
  el.loop = true;
  const node = ctx.createMediaElementSource(el);
  node.connect(ctx.destination); // so you can hear it
  const stop = () => {
    el.pause();
    el.removeAttribute('src');
    el.load(); // let go of the download and the decoder
    node.disconnect();
    cleanup();
  };
  try {
    // Called before any await, so it still counts as part of the tap: phones only start audio in response to one.
    await el.play();
  } catch (err) {
    stop();
    throw (err as Error).name === 'NotSupportedError' ? new Error(`Can't play "${label}": unsupported audio format.`) : err;
  }
  return { kind, label, node, mediaTime: () => el.currentTime, stop };
}

/**
 * Chrome switches to the tab you share, leaving the dancer behind. Ask it to stay
 * on this page ("Conditional Focus", Chrome and Edge 109+). It must be asked at
 * once, in the same task that sharing started in. Sharing a whole screen has
 * nothing to switch to, so the request is refused then: that's fine.
 */
export function stayInFront(controller: Pick<CaptureController, 'setFocusBehavior'> | undefined): void {
  try {
    controller?.setFocusBehavior?.('no-focus-change');
  } catch {
    // A whole screen, or a browser that doesn't offer the choice.
  }
}
