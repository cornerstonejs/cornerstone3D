import {
  frameNumberToTimeSeconds,
  timeSecondsToFrameNumber,
} from '../../../utilities/VideoUtilities';
import { setVideoTime } from './setVideoTime';
import { videoLoadError } from './videoLoadError';

/**
 * How long after a pause or a `seeked` event the browser can still paint a
 * frame. Chrome and Safari painted up to 25 ms late.
 */
const LATE_PAINT_MS = 100;

/**
 * How far a painted frame can be from the media clock, in seconds at the rate
 * of playback: some refreshes of a slow screen.
 */
const PAINT_DELAY_SECONDS = 0.1;

/** The RGBA pixels of one video frame, with the frame number they show. */
export type VideoFramePixels = Uint8ClampedArray & {
  frameNumber?: number;
  getRange?: () => [number, number];
};

/** The pixels of a frame, or none, with the frame number -1. */
export function createFramePixels(
  data = new Uint8ClampedArray(),
  frameNumber = -1
): VideoFramePixels {
  return Object.assign(data, {
    frameNumber,
    getRange: (): [number, number] => [0, 255],
  });
}

/**
 * What the picture does:
 * - `still`: it stands on the frame of the clock.
 * - `playing`: the frames of playback pass.
 * - `stopping`: the video has paused, and a last frame can still come.
 * - `seeking`: the frame of a seek is not painted yet.
 */
type PicturePhase = 'still' | 'playing' | 'stopping' | 'seeking';

/**
 * The picture of a video element, by frame.
 *
 * A video element has a clock, `currentTime`, and a picture, and the two are
 * not in step. In playback the picture is up to two frames ahead of the clock
 * or behind it. After a pause and after `seeked` a frame can still be on its
 * way to the screen, and in Safari a seek that starts before it arrives can
 * lose its own picture for good.
 *
 * So this class names the frames of playback by the time stamp of each paint
 * (`requestVideoFrameCallback`), runs one seek at a time, of which the newest
 * wins, and tells when the picture stands still on the frame of the clock. In
 * a browser without these callbacks the clock names the frame, and `seeked`
 * ends a seek.
 *
 * After a media error, as of a frame that the browser cannot decode, the
 * element shows no other picture and ends no seek. The frame before stays, and
 * each wait for another one rejects.
 *
 * @internal
 */
export default class VideoPicture {
  /**
   * Called with each frame that shows in passing: a frame of playback, or the
   * frame of a seek while a newer one waits.
   */
  onFrame?: (frameNumber: number) => void;

  /** Called when the picture stands still, after a pause or a seek. */
  onStill?: (frameNumber: number) => void;

  /** Called with a media error, after which no other frame shows. */
  onFailed?: (error: Error) => void;

  private phase: PicturePhase = 'still';

  /** The time of the seek that waits for the picture of the one before. */
  private nextTimeSeconds?: number;

  /** The frame that the browser painted last since it played or sought. */
  private paintedFrameNumber?: number;

  /**
   * The picture of a frame of playback, copied when the browser painted it:
   * at any later time the element can show the next one already.
   */
  private copy?: { canvas: HTMLCanvasElement; frameNumber: number };

  /** The pixels that `readPixels` read last. */
  private pixels?: VideoFramePixels;

  /**
   * Whether a `VideoFrame` of the element has the time stamp of its picture, as
   * in Chrome. Safari and Firefox give 0. Undefined until a frame after the
   * first one tells.
   */
  private hasFrameStamps?: boolean =
    typeof VideoFrame === 'function' ? undefined : false;

  /** Whether a picture was read since the last paint of playback. */
  private isRead = false;

  private latePaintTimer?: ReturnType<typeof setTimeout>;
  private cancelNextFrame?: () => void;
  private waiting: Array<{
    resolve: () => void;
    reject: (error: Error) => void;
  }> = [];
  private readonly listeners: Record<string, () => void>;

  constructor(
    private readonly element: HTMLVideoElement,
    private readonly fps: number,
    private readonly numberOfFrames: number,
    private readonly displaySetId = ''
  ) {
    this.listeners = {
      play: () => this.startPlayback(),
      pause: () => this.stopPlayback(),
      seeking: () => this.enterSeek(),
      seeked: () => this.endSeek(),
      error: () => this.fail(),
    };

    for (const [type, listener] of Object.entries(this.listeners)) {
      element.addEventListener(type, listener);
    }

    if (this.reportsPaints) {
      this.followPaints();
    }
  }

  dispose(): void {
    for (const [type, listener] of Object.entries(this.listeners)) {
      this.element.removeEventListener(type, listener);
    }

    clearTimeout(this.latePaintTimer);
    this.cancelNextFrame?.();
    this.cancelNextFrame = undefined;
    this.onFrame = undefined;
    this.onStill = undefined;
    this.onFailed = undefined;
    this.copy = undefined;
    this.dropPixels();
    this.resolveWaiting();
  }

  /** The time of the clock, or the one that was asked for last. */
  get timeSeconds(): number {
    return this.nextTimeSeconds ?? Math.max(0, this.element.currentTime || 0);
  }

  /**
   * The number of the frame: the one painted last in playback, and otherwise
   * the one of the time, which is the frame asked for during a seek.
   */
  get frameNumber(): number {
    const clockFrameNumber = timeSecondsToFrameNumber(
      this.timeSeconds,
      this.fps
    );
    const painted = this.paintedFrameNumber;

    if (painted === undefined || this.isSeeking || this.element.ended) {
      return clockFrameNumber;
    }

    // A hidden page gets no frame callbacks while its video plays on.
    return Math.abs(clockFrameNumber - painted) <=
      1 + PAINT_DELAY_SECONDS * this.fps * this.element.playbackRate
      ? painted
      : clockFrameNumber;
  }

  /** Whether the picture of the frame that was asked for has not come yet. */
  get isSeeking(): boolean {
    return (
      this.element.seeking ||
      this.phase === 'seeking' ||
      this.nextTimeSeconds !== undefined
    );
  }

  /**
   * Whether the frame of a time shows already, or the browser can seek it.
   */
  canShow(timeSeconds: number): boolean {
    return (
      timeSeconds === this.timeSeconds ||
      this.frameNumberAt(timeSeconds) === this.frameNumber ||
      this.canSeekTo(timeSeconds)
    );
  }

  /**
   * Goes to a time, unless the video is there: a small drift of the clock in
   * playback is no seek, and a step into another frame of a paused video is.
   * A video that the browser cannot seek there stays where it is.
   */
  goTo(timeSeconds: number): void {
    if (timeSeconds === this.timeSeconds || !this.canSeekTo(timeSeconds)) {
      return;
    }

    if (
      Math.abs(this.timeSeconds - timeSeconds) > 0.5 / this.fps ||
      (this.element.paused &&
        this.frameNumber !== timeSecondsToFrameNumber(timeSeconds, this.fps))
    ) {
      this.seek(timeSeconds);
    }
  }

  /**
   * Seeks to a time. A paused video whose picture has not come yet keeps the
   * seek until it has.
   */
  seek(timeSeconds: number): void {
    if (this.reportsPaints && this.element.paused && !this.isStill) {
      this.nextTimeSeconds = timeSeconds;
      return;
    }

    this.startSeek(timeSeconds);
  }

  /**
   * Resolves once the picture of the frame that was asked for last shows, and
   * rejects when a media error leaves it out. A caller that does not wait gets
   * no unhandled rejection: `onFailed` reports the error.
   */
  whenShown(): Promise<void> {
    if (!this.isSeeking) {
      return Promise.resolve();
    }

    const shown = new Promise<void>((resolve, reject) => {
      if (this.element.error) {
        reject(videoLoadError(this.displaySetId, this.element));
      } else {
        this.waiting.push({ resolve, reject });
      }
    });

    shown.catch(() => undefined);

    return shown;
  }

  play(): Promise<void> {
    if (this.nextTimeSeconds !== undefined) {
      this.startSeek(this.nextTimeSeconds);
    }

    return this.element.play().then(() => this.startPlayback());
  }

  pause(): void {
    this.element.pause();
  }

  /**
   * The picture of a frame on a canvas, which the next read can overwrite. In
   * playback it is a copy made at the paint of the frame, as long as each frame
   * is read, or now when the element still shows that frame.
   *
   * @returns undefined while the picture is not known to be that frame.
   */
  read(frameNumber: number): HTMLCanvasElement | undefined {
    const { element } = this;

    if (
      !element.videoWidth ||
      !element.videoHeight ||
      this.isSeeking ||
      element.readyState < HTMLMediaElement.HAVE_CURRENT_DATA
    ) {
      return;
    }

    if (this.isStill) {
      return this.copyPicture(frameNumber, element);
    }

    if (this.copy?.frameNumber !== frameNumber) {
      this.copyStampedPicture(frameNumber);
    }

    this.isRead = true;

    return this.copy?.frameNumber === frameNumber
      ? this.copy.canvas
      : undefined;
  }

  /**
   * Reads the pixels of the frame on display through a canvas, once per
   * frame number. During a seek only the pixels that were read before it are
   * those of the frame on display.
   *
   * @returns No pixels while the picture is not known to be that frame.
   */
  readPixels(frameNumber: number): VideoFramePixels {
    if (this.pixels?.frameNumber === frameNumber) {
      return this.pixels;
    }

    const canvas = this.read(frameNumber);

    if (!canvas) {
      return createFramePixels();
    }

    this.pixels = createFramePixels(
      canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
        .data,
      frameNumber
    );

    return this.pixels;
  }

  /** Reads the pixels again at the next call, also those of the same frame. */
  dropPixels(): void {
    this.pixels = undefined;
  }

  private get reportsPaints(): boolean {
    return typeof this.element.requestVideoFrameCallback === 'function';
  }

  private get isStill(): boolean {
    return (
      this.phase === 'still' && this.element.paused && !this.element.seeking
    );
  }

  private frameNumberAt(timeSeconds: number): number {
    return Math.min(
      timeSecondsToFrameNumber(timeSeconds, this.fps),
      this.numberOfFrames
    );
  }

  /**
   * Whether a seek to a time ends on the frame of that time. A browser goes to
   * the nearest time that it can seek: with a server that does not support HTTP
   * Range requests that is 0 for every time in Chromium. A browser that names
   * no time at all is asked.
   */
  private canSeekTo(timeSeconds: number): boolean {
    const { seekable } = this.element;

    for (let index = 0; index < seekable.length; index++) {
      const nearestSeconds = Math.max(
        seekable.start(index),
        Math.min(timeSeconds, seekable.end(index))
      );

      if (
        this.frameNumberAt(nearestSeconds) === this.frameNumberAt(timeSeconds)
      ) {
        return true;
      }
    }

    return seekable.length === 0;
  }

  private startSeek(timeSeconds: number): void {
    this.nextTimeSeconds = undefined;
    setVideoTime(this.element, timeSeconds, this.fps);

    if (this.element.seeking || this.element.error) {
      this.enterSeek();
    }
  }

  private enterSeek(): void {
    clearTimeout(this.latePaintTimer);
    this.paintedFrameNumber = undefined;
    this.phase = 'seeking';
  }

  private endSeek(): void {
    // A newer seek is under way: its own event tells when it ends.
    if (this.element.seeking) {
      return;
    }

    if (!this.element.paused) {
      this.startPlayback();
      return;
    }

    if (this.reportsPaints && this.paintedFrameNumber === undefined) {
      this.afterLatePaint(() => this.standStill());
    } else {
      this.standStill();
    }
  }

  private fail(): void {
    const error = videoLoadError(this.displaySetId, this.element);
    const waiting = this.waiting.splice(0);

    clearTimeout(this.latePaintTimer);
    this.onFailed?.(error);
    waiting.forEach(({ reject }) => reject(error));
  }

  private startPlayback(): void {
    if (this.element.paused) {
      return;
    }

    clearTimeout(this.latePaintTimer);

    if (!this.element.seeking) {
      this.phase = 'playing';
      this.resolveWaiting();
    }

    if (!this.reportsPaints && !this.cancelNextFrame) {
      this.followClock();
    }
  }

  private stopPlayback(): void {
    if (!this.element.paused || this.phase !== 'playing') {
      return;
    }

    this.phase = 'stopping';

    if (this.reportsPaints) {
      this.afterLatePaint(() => this.settle());
    } else {
      this.settle();
    }
  }

  /**
   * Puts the clock of a video that has stopped onto the frame of its picture.
   * It seeks also when both are at one frame: the browser can have taken one
   * more frame without a paint, and the seek brings the right one back. At its
   * end a video shows its last frame, and a seek there would take away that it
   * has ended. A video that the browser cannot seek there keeps its clock, and
   * the paint goes on to name the frame.
   */
  private settle(): void {
    if (this.nextTimeSeconds !== undefined) {
      this.startSeek(this.nextTimeSeconds);
      return;
    }

    if (this.element.ended) {
      this.standStill();
      return;
    }

    const { frameNumber } = this;
    const timeSeconds = frameNumberToTimeSeconds(frameNumber + 0.5, this.fps);

    if (this.canSeekTo(timeSeconds)) {
      this.startSeek(timeSeconds);
    } else {
      this.standStill(frameNumber);
    }
  }

  /**
   * @param paintedFrameNumber - the frame of the picture, when the clock can be
   * at another one.
   */
  private standStill(paintedFrameNumber?: number): void {
    clearTimeout(this.latePaintTimer);
    this.phase = 'still';
    this.paintedFrameNumber = paintedFrameNumber;

    const frameNumber =
      paintedFrameNumber ??
      timeSecondsToFrameNumber(this.element.currentTime, this.fps);

    if (this.nextTimeSeconds === undefined) {
      // A listener can start another seek, whose promise is not for this one.
      const waiting = this.waiting.splice(0);

      this.dropPixels();
      this.onStill?.(frameNumber);
      waiting.forEach(({ resolve }) => resolve());
      return;
    }

    this.onFrame?.(frameNumber);

    if (this.nextTimeSeconds !== undefined) {
      this.startSeek(this.nextTimeSeconds);
    }
  }

  private resolveWaiting(): void {
    this.waiting.splice(0).forEach(({ resolve }) => resolve());
  }

  private afterLatePaint(callback: () => void): void {
    clearTimeout(this.latePaintTimer);
    this.latePaintTimer = setTimeout(callback, LATE_PAINT_MS);
  }

  /** Follows every frame that the browser paints, by its time stamp. */
  private followPaints(): void {
    const handle = this.element.requestVideoFrameCallback((_now, frame) => {
      const { duration } = this.element;

      this.followPaints();
      // Firefox counts on past the end of a video that loops.
      this.takePaint(
        duration < Infinity ? frame.mediaTime % duration : frame.mediaTime
      );
    });

    this.cancelNextFrame = () => this.element.cancelVideoFrameCallback(handle);
  }

  /** Follows the clock on every animation frame while the video plays. */
  private followClock(): void {
    const handle = requestAnimationFrame(() => {
      this.cancelNextFrame = undefined;

      if (!this.element.paused) {
        this.followClock();
        this.onFrame?.(this.frameNumber);
      }
    });

    this.cancelNextFrame = () => cancelAnimationFrame(handle);
  }

  private takePaint(mediaTime: number): void {
    if (this.phase === 'still') {
      return;
    }

    if (this.phase === 'seeking') {
      if (this.isPaintOfSeek(mediaTime)) {
        this.paintedFrameNumber = this.toFrameNumber(mediaTime);

        if (!this.element.seeking && this.element.paused) {
          this.standStill();
        }
      }

      return;
    }

    this.paintedFrameNumber = this.toFrameNumber(mediaTime);

    if (this.isRead) {
      this.copyPaintedPicture(this.paintedFrameNumber);
      this.isRead = this.copy?.frameNumber !== this.paintedFrameNumber;
    }

    if (this.phase === 'stopping') {
      this.afterLatePaint(() => this.settle());
    }

    this.onFrame?.(this.frameNumber);
  }

  /**
   * Whether a paint is that of the time of the clock and not one that was
   * still on its way: it starts at most one frame before that time.
   */
  private isPaintOfSeek(mediaTime: number): boolean {
    const age = (this.element.currentTime - mediaTime) * this.fps;

    return age > -0.05 && age < 1.05;
  }

  /** The time stamp of a frame is its start, up to the rounding of the file. */
  private toFrameNumber(mediaTime: number): number {
    return Math.min(
      timeSecondsToFrameNumber(mediaTime + 0.5 / this.fps, this.fps),
      this.numberOfFrames
    );
  }

  /**
   * Copies the picture of a paint, at its callback, when it is certain. The
   * element does not say which frame it draws: in Safari that of the paint, or
   * the next one on a busy page, and in Firefox that of the clock. So without a
   * time stamp the paint and the clock must name one frame.
   */
  private copyPaintedPicture(frameNumber: number): void {
    this.copyStampedPicture(frameNumber);

    if (
      this.hasFrameStamps === false &&
      timeSecondsToFrameNumber(this.element.currentTime, this.fps) ===
        frameNumber
    ) {
      this.copyPicture(frameNumber, this.element);
    }
  }

  /** Copies the picture now if its own time stamp names the frame. */
  private copyStampedPicture(frameNumber: number): void {
    if (this.hasFrameStamps === false) {
      return;
    }

    let picture: VideoFrame;

    try {
      picture = new VideoFrame(this.element);
    } catch {
      // No picture yet, or a video of another origin, whose pixels are closed.
      return;
    }

    if (picture.timestamp > 0) {
      this.hasFrameStamps = true;
    } else if (frameNumber > 1) {
      this.hasFrameStamps = false;
    }

    if (
      this.hasFrameStamps &&
      this.toFrameNumber(picture.timestamp / 1e6) === frameNumber
    ) {
      this.copyPicture(frameNumber, picture);
    }

    picture.close();
  }

  private copyPicture(
    frameNumber: number,
    picture: CanvasImageSource
  ): HTMLCanvasElement {
    const canvas = this.copy?.canvas ?? document.createElement('canvas');

    canvas.width = this.element.videoWidth;
    canvas.height = this.element.videoHeight;
    canvas.getContext('2d').drawImage(picture, 0, 0);
    this.copy = { canvas, frameNumber };

    return canvas;
  }
}
