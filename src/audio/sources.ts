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
}

export async function openMic(ctx: AudioContext): Promise<AudioSource> {
  const stream = await navigator.mediaDevices.getUserMedia({
    // Processing meant for voice calls flattens drum hits, so turn it off.
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  const node = ctx.createMediaStreamSource(stream);
  // Not connected to the speakers: that would feed back.
  return {
    kind: 'mic',
    label: stream.getAudioTracks()[0]?.label || 'Microphone',
    node,
    stop: () => {
      node.disconnect();
      stream.getTracks().forEach((t) => t.stop());
    },
  };
}

export async function openTabAudio(ctx: AudioContext): Promise<AudioSource> {
  if (!navigator.mediaDevices.getDisplayMedia) {
    throw new Error('This browser cannot capture tab audio. Try Chrome or Edge on desktop.');
  }
  // Chrome requires video to be requested to offer audio sharing.
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
  const audio = stream.getAudioTracks();
  stream.getVideoTracks().forEach((t) => t.stop());
  if (audio.length === 0) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('No audio was shared. Pick a tab and tick "Share tab audio".');
  }
  const node = ctx.createMediaStreamSource(new MediaStream(audio));
  return {
    kind: 'tab',
    label: audio[0].label || 'Shared tab audio',
    node,
    stop: () => {
      node.disconnect();
      audio.forEach((t) => t.stop());
    },
  };
}

export async function openFile(ctx: AudioContext, file: File): Promise<AudioSource> {
  const url = URL.createObjectURL(file);
  const el = new Audio(url);
  el.loop = true;
  const node = ctx.createMediaElementSource(el);
  node.connect(ctx.destination); // so you can hear it
  await el.play();
  return {
    kind: 'file',
    label: file.name,
    node,
    mediaTime: () => el.currentTime,
    stop: () => {
      el.pause();
      node.disconnect();
      URL.revokeObjectURL(url);
    },
  };
}
