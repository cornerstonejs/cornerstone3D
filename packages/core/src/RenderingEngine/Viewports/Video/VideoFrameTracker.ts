import type VideoPicture from './VideoPicture';

/** A video whose frames are tracked. */
export interface TrackedVideo {
  /** What `getVideoElement` of the viewport gives. */
  element?: HTMLVideoElement;
  picture: VideoPicture;
  /** The first and the last frame number of the video. */
  frameRange: readonly [number, number];
}

/** What the tracker asks the viewport for, and what it tells it. */
export interface VideoFrameTrackerHost {
  /**
   * The video whose frames the viewport shows now, which can be one that is not
   * tracked yet.
   */
  getVideo(): TrackedVideo | undefined;
  /**
   * The current frame number: `frameNumber` of the tracker, unless a class of
   * the application overrides `getFrameNumber` of the viewport.
   */
  getFrameNumber(): number;
  /** Once the viewport is destroyed, what a video does reaches nobody. */
  isDestroyed(): boolean;
  /** The clock of the video can have moved. */
  onTimeChanged(): void;
  /** The browser can have started or ended a seek. */
  onSeekChanged(): void;
  /** A media error leaves out the frame that was asked for. */
  onSeekFailed(error: Error): void;
  /** A frame of playback shows. The host tells of it with `tell`. */
  onPlaybackFrame(): void;
  /** Another frame shows than the one before; `mount` for the first of a view. */
  onNewFrame(frameNumber: number, cause: 'mount' | 'navigation'): void;
  /** The picture stands still on the frame that the host knows already. */
  onSameFrame(): void;
}

/**
 * Follows the frames of the video that a viewport shows. It knows which frame
 * is on display, also while the browser seeks another one, and tells the
 * viewport once of each new one.
 *
 * @internal
 */
export default class VideoFrameTracker {
  private trackedElement?: HTMLVideoElement;
  private stopTracking?: () => void;

  /** The number of the frame that the host was told of last. */
  private lastFrameNumber?: number;

  constructor(private readonly host: VideoFrameTrackerHost) {}

  /**
   * The current frame number: the frame that the browser painted last while the
   * video plays, and otherwise the one of the current time, which is the frame
   * that was asked for while the browser seeks it. 1 without a video.
   */
  get frameNumber(): number {
    const video = this.host.getVideo();

    return video ? this.clampFrameNumber(video.picture.frameNumber) : 1;
  }

  /**
   * The number of the frame on display: the current frame, and while the
   * browser seeks one the frame that the host was told of last.
   */
  get displayedFrameNumber(): number {
    const frameNumber = this.host.getFrameNumber();

    return this.host.getVideo()?.picture.isSeeking
      ? (this.lastFrameNumber ?? frameNumber)
      : frameNumber;
  }

  /** Whether the browser seeks a frame other than the one on display. */
  get isAwaitingFrame(): boolean {
    return (
      this.lastFrameNumber !== undefined &&
      this.displayedFrameNumber !== this.host.getFrameNumber()
    );
  }

  /** Starts a new view: the next frame that shows is its first one. */
  startView(): void {
    this.lastFrameNumber = undefined;
  }

  /** Tracks the video that the viewport shows now, in place of the last one. */
  track(): void {
    const { element, picture } = this.host.getVideo() ?? {};

    if (
      !element ||
      this.trackedElement === element ||
      this.host.isDestroyed()
    ) {
      return;
    }

    this.untrack();

    const { host } = this;
    const onTimeChanged = () => host.onTimeChanged();
    const onPause = () => this.tellPausedFrame();
    const onSeeking = () => host.onSeekChanged();

    // What was read while the video loaded can be of another picture.
    picture.dropPixels();
    picture.onFrame = (frameNumber) => {
      if (element.paused) {
        this.showFrame(this.clampFrameNumber(frameNumber));
      } else {
        host.onPlaybackFrame();
      }
    };
    picture.onStill = (frameNumber) => {
      onTimeChanged();

      // The pixels can be read now, also of a frame that shows already.
      if (!this.showFrame(this.clampFrameNumber(frameNumber))) {
        host.onSameFrame();
      }
    };
    picture.onFailed = (error) => host.onSeekFailed(error);
    element.addEventListener('loadedmetadata', onTimeChanged);
    element.addEventListener('timeupdate', onTimeChanged);
    element.addEventListener('pause', onPause);
    element.addEventListener('seeking', onSeeking);

    this.trackedElement = element;
    this.stopTracking = () => {
      picture.dropPixels();
      picture.onFrame = undefined;
      picture.onStill = undefined;
      picture.onFailed = undefined;
      element.removeEventListener('loadedmetadata', onTimeChanged);
      element.removeEventListener('timeupdate', onTimeChanged);
      element.removeEventListener('pause', onPause);
      element.removeEventListener('seeking', onSeeking);
    };

    onTimeChanged();
  }

  untrack(): void {
    this.stopTracking?.();
    this.stopTracking = undefined;
    this.trackedElement = undefined;
  }

  /**
   * Tells of the frame that a mount shows, unless the host knows a frame of
   * this view already or a seek will end on another one.
   */
  tellMountedFrame(): void {
    if (
      this.lastFrameNumber === undefined &&
      !this.host.getVideo()?.picture.isSeeking
    ) {
      this.tell(this.host.getFrameNumber());
    }
  }

  /** A pause can land on a frame that playback has not yet visited. */
  tellPausedFrame(): void {
    const video = this.host.getVideo();

    if (!video?.element?.paused || this.host.isDestroyed()) {
      return;
    }

    this.host.onTimeChanged();

    if (!video.picture.isSeeking) {
      this.showFrame(this.host.getFrameNumber());
    }
  }

  /**
   * Tells the host of a frame that is another one than before.
   *
   * @returns False for the frame that the host knows already.
   */
  tell(frameNumber: number): boolean {
    if (frameNumber === this.lastFrameNumber) {
      return false;
    }

    if (this.host.getVideo()?.element && !this.host.isDestroyed()) {
      const cause = this.lastFrameNumber === undefined ? 'mount' : 'navigation';

      this.lastFrameNumber = frameNumber;
      this.host.onSeekChanged();
      this.host.onNewFrame(frameNumber, cause);
    }

    return true;
  }

  private showFrame(frameNumber: number): boolean {
    this.host.onSeekChanged();

    return this.tell(frameNumber);
  }

  /** The frame number within the frames of the video on display. */
  private clampFrameNumber(frameNumber: number): number {
    const [first, last] = this.host.getVideo().frameRange;

    return Math.max(first, Math.min(frameNumber, last));
  }
}
