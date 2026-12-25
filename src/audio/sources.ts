/**
 * Audio inputs. Each returns a node to analyse plus a stop() to release it.
 *
 * - mic:    a microphone (point it at your speakers, or use a loopback device).
 * - tab:    Chrome/Edge screen-share with "Share tab audio" (e.g. a SoundCloud,
 *           YouTube or Spotify web tab). On Windows/ChromeOS you can share the whole
 *           system's audio.
 * - file:   a local audio file, played through the page.
 */

export type SourceKind = 'mic' | 'tab' | 'file';

export interface AudioSource {
  kind: SourceKind;
  label: string;
  node: AudioNode;
  stop(): void;
  /** Playback position within the source, when known (files only). */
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
  const el = new Audio(url);
  el.loop = true;
  const node = ctx.createMediaElementSource(el);
  node.connect(ctx.destination); // so you can hear it
  const stop = () => {
    el.pause();
    el.removeAttribute('src');
    node.disconnect();
    URL.revokeObjectURL(url);
  };
  try {
    await el.play();
  } catch (err) {
    stop();
    throw (err as Error).name === 'NotSupportedError' ? new Error(`Can't play "${file.name}": unsupported audio format.`) : err;
  }
  return { kind: 'file', label: file.name, node, mediaTime: () => el.currentTime, stop };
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
