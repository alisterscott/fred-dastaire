/**
 * The "Record" button: records the dancing and the music, as they happen, to a video file that downloads when you
 * stop. Desktop only, like sharing tab audio: phones are short of memory already, and saving a file there is awkward.
 *
 * The picture is copied, letterboxed, into a recording canvas of a fixed size, because the dancing canvas changes
 * size as clips of other shapes come and go, which a recording can't.
 */

/** Formats to record in, best first: MP4 (H.264 and AAC) plays everywhere, including on phones; WebM where it can't. */
export const FORMATS = [
  { mimeType: 'video/mp4;codecs=avc1,mp4a.40.2', extension: 'mp4' },
  { mimeType: 'video/mp4', extension: 'mp4' },
  { mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm' },
  { mimeType: 'video/webm;codecs=vp8,opus', extension: 'webm' },
  { mimeType: 'video/webm', extension: 'webm' },
] as const;
export type Format = (typeof FORMATS)[number];

/** The best format the browser can record, or null if it can record none of them. */
export function pickFormat(isSupported: (mimeType: string) => boolean): Format | null {
  return FORMATS.find((f) => isSupported(f.mimeType)) ?? null;
}

/** Recordings are at most this size (it's what video sites and phones expect), and never longer than MAX_SEC. */
export const MAX_SIZE = { width: 1280, height: 720 };
export const MAX_SEC = 10 * 60;
const FPS = 30;
const BITS_PER_SECOND = 5_000_000;

/** The recording's size for a picture this shape: as big as fits in MAX_SIZE, in even numbers of pixels (H.264 needs them). */
export function recordingSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(MAX_SIZE.width / width, MAX_SIZE.height / height);
  const even = (n: number) => Math.max(2, 2 * Math.round(n / 2));
  return { width: even(width * scale), height: even(height * scale) };
}

/** Where a picture goes inside a frame: as big as fits, centred, keeping its shape. */
export function fitInside(width: number, height: number, frameW: number, frameH: number) {
  const scale = Math.min(frameW / width, frameH / height);
  const w = width * scale;
  const h = height * scale;
  return { x: (frameW - w) / 2, y: (frameH - h) / 2, width: w, height: h };
}

/** The downloaded file's name, from when the recording started: e.g. fred-dastaire-2026-12-26-1430.mp4. */
export function recordingName(start: Date, extension: string): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const day = `${start.getFullYear()}-${two(start.getMonth() + 1)}-${two(start.getDate())}`;
  return `fred-dastaire-${day}-${two(start.getHours())}${two(start.getMinutes())}.${extension}`;
}

/** A recording's length so far, as minutes and seconds: 0:07, 1:30. */
export function clockTime(sec: number): string {
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Whether to offer recording: on a computer (not touch only), in a browser that can record a canvas. */
export function canRecord(touchOnly: boolean): boolean {
  return (
    !touchOnly &&
    typeof MediaRecorder !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function' &&
    pickFormat((t) => MediaRecorder.isTypeSupported(t)) !== null
  );
}

/** One recording, from start() to stop(). */
export class Recording {
  readonly name: string;
  /** Why the browser stopped the recording, if it did. */
  error: string | null = null;
  private readonly canvas = document.createElement('canvas');
  private readonly g: CanvasRenderingContext2D;
  private readonly recorder: MediaRecorder;
  private readonly chunks: Blob[] = [];
  private readonly finished: Promise<Blob>;
  private readonly startedAt = performance.now();

  /** Starts recording at once. `picture` sets the recording's shape; `audio` is the music. */
  constructor(picture: HTMLCanvasElement, audio: MediaStream, format: Format, start = new Date()) {
    this.name = recordingName(start, format.extension);
    Object.assign(this.canvas, recordingSize(picture.width, picture.height));
    this.g = this.canvas.getContext('2d')!;
    this.draw(picture);
    const stream = new MediaStream([...this.canvas.captureStream(FPS).getVideoTracks(), ...audio.getAudioTracks()]);
    this.recorder = new MediaRecorder(stream, { mimeType: format.mimeType, videoBitsPerSecond: BITS_PER_SECOND });
    this.recorder.ondataavailable = (e) => {
      if (e.data.size) this.chunks.push(e.data);
    };
    this.recorder.onerror = (e) => {
      this.error = (e as Event & { error?: DOMException }).error?.message || 'the browser stopped it';
    };
    this.finished = new Promise((resolve) => {
      // On an error the recorder stops too: keep what was recorded until then.
      this.recorder.onstop = () => {
        stream.getVideoTracks().forEach((t) => t.stop());
        resolve(new Blob(this.chunks, { type: this.recorder.mimeType || format.mimeType }));
      };
    });
    this.recorder.start(1000); // a chunk a second, so a long recording isn't one huge buffer at the end
  }

  /** Seconds recorded so far. */
  get seconds(): number {
    return (performance.now() - this.startedAt) / 1000;
  }

  /** Whether it's time to stop: at MAX_SEC, or if the browser has stopped it (e.g. on an error). */
  get due(): boolean {
    return this.recorder.state === 'inactive' || this.seconds >= MAX_SEC;
  }

  /** Copy the dancing into the recording. */
  draw(picture: HTMLCanvasElement): void {
    const { width, height } = this.canvas;
    this.g.fillStyle = '#000';
    this.g.fillRect(0, 0, width, height);
    if (!picture.width || !picture.height) return;
    const to = fitInside(picture.width, picture.height, width, height);
    this.g.imageSmoothingQuality = 'high';
    this.g.drawImage(picture, to.x, to.y, to.width, to.height);
  }

  /** Stop, and get the video. */
  stop(): Promise<Blob> {
    if (this.recorder.state !== 'inactive') this.recorder.stop();
    return this.finished;
  }
}

/** Save a file to the computer's downloads. */
export function download(blob: Blob, name: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  // Give the browser time to start the download before letting go of the file.
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
