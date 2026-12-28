import { videoLoadError } from './videoLoadError';
import type { LoadedData } from '../ViewportArchitectureTypes';
import type {
  VideoElementRendering,
  VideoStreamPayload,
} from './VideoViewportTypes';

/**
 * How long a video whose network stopped before its first frame may take to
 * load the frame by itself before it plays muted to get it. Chrome stops for
 * a moment after the metadata and goes on loading; Safari on iOS stays
 * stopped.
 */
const FRAME_DATA_GRACE_MS = 250;

/**
 * Shows the frame of the mount of a video, paused, as the legacy viewport
 * does: the video does not play, it only seeks to that frame when it shows
 * another one, and waits until the frame is painted. The frame is the one
 * at `targetTimeSeconds`, the time of the view: the first frame of the
 * range for the video that set the view up. A video that played
 * to load its frame (`playMutedForFrameData`) can show a later frame at the
 * pause while `currentTime` has not moved, and a seek to the time that the
 * element has already shows nothing new, so it seeks one frame on and then
 * to the frame to show. Rejects with `videoLoadError` when the video fails
 * before its first frame.
 */
export async function showFirstVideoFrame(
  rendering: VideoElementRendering | undefined,
  videoData: LoadedData<VideoStreamPayload>,
  targetTimeSeconds: number
): Promise<void> {
  if (!rendering) {
    return;
  }

  const { element } = rendering;
  const played = await waitForVideoReady(element, videoData.id);

  element.pause();

  if (played) {
    await seekVideoElement(
      rendering,
      targetTimeSeconds + 1 / Math.max(1, videoData.fps),
      true
    );
  }

  await seekVideoElement(rendering, targetTimeSeconds, played);
  // Chrome can lose the picture of a seek that starts within two animation
  // frames of the paint before it. The next draw brings it back, but nothing
  // draws after a mount, so an application that opens a video and goes to a
  // frame saw the first one under the number of the other.
  for (let frame = 0; frame < 2; frame++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

/**
 * Waits until a video element has the data of its current frame. When the
 * network stops first and is still stopped, with no frame, after
 * `FRAME_DATA_GRACE_MS`, it plays the video muted to get the frame
 * (`playMutedForFrameData`). Gives whether it played. Rejects with
 * `videoLoadError` when the element has or fires a media error before the
 * frame or finishes loading with zero duration and no data. An isolated
 * `stalled` or `abort` does not end the wait.
 */
async function waitForVideoReady(
  element: HTMLVideoElement,
  displaySetId: string
): Promise<boolean> {
  if (element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
    return false;
  }

  if (element.error) {
    throw videoLoadError(displaySetId, element);
  }

  let played = false;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;

  await new Promise<void>((resolve, reject) => {
    const onReady = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(videoLoadError(displaySetId, element));
    };
    const playIfStillStopped = () => {
      if (
        element.readyState < HTMLMediaElement.HAVE_CURRENT_DATA &&
        element.networkState === HTMLMediaElement.NETWORK_IDLE
      ) {
        // WebKit can parse a container, then report zero duration without
        // a MediaError for an unsupported codec. In that state even a muted
        // play() stays pending. Live and still-loading sources keep waiting.
        if (element.duration === 0 && element.buffered.length === 0) {
          cleanup();
          reject(videoLoadError(displaySetId, element, 'no decodable frame'));
          return;
        }
        element.removeEventListener('suspend', onSuspend);
        played = true;
        playMutedForFrameData(element);
      }
    };
    const onSuspend = () => {
      if (element.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        clearTimeout(graceTimer);
        graceTimer = setTimeout(playIfStillStopped, FRAME_DATA_GRACE_MS);
      }
    };
    const cleanup = () => {
      clearTimeout(graceTimer);
      element.removeEventListener('loadeddata', onReady);
      element.removeEventListener('canplay', onReady);
      element.removeEventListener('suspend', onSuspend);
      element.removeEventListener('error', onError);
    };

    element.addEventListener('loadeddata', onReady, { once: true });
    element.addEventListener('canplay', onReady, { once: true });
    element.addEventListener('suspend', onSuspend);
    element.addEventListener('error', onError);

    if (element.networkState === HTMLMediaElement.NETWORK_IDLE) {
      onSuspend();
    }
  });

  return played;
}

/**
 * Makes Safari on iOS load the frame of a paused video. Safari loads only the
 * metadata of a video that has not played and then stops (`suspend`), so the
 * first frame never comes. A muted video may play there without a tap: it
 * plays muted and pauses at once, and its own `muted` comes back. The caller
 * then seeks to the frame to show. Chrome too stops for a moment after the
 * metadata (`suspend`, the network idle) and then loads the frame by
 * itself; `waitForVideoReady` plays only when the network is still stopped
 * after `FRAME_DATA_GRACE_MS`.
 */
function playMutedForFrameData(element: HTMLVideoElement): void {
  const { muted } = element;

  element.muted = true;
  element
    .play()
    .then(() => element.pause())
    .catch(() => undefined)
    .finally(() => {
      element.muted = muted;
    });
}

/**
 * Seeks a video element and waits for `seeked` and for the picture of the
 * seek. Without `always` it does nothing when the element is within a millisecond of the time. A video
 * with a media error does not seek, and an error during the seek ends the
 * wait: an error after the first frame does not fail a mount, which keeps
 * the frame that the video has.
 */
async function seekVideoElement(
  { element, picture }: VideoElementRendering,
  timeSeconds: number,
  always = false
): Promise<void> {
  if (
    element.error ||
    (!always && Math.abs((element.currentTime || 0) - timeSeconds) <= 0.001)
  ) {
    return;
  }

  await new Promise<void>((resolve) => {
    const onDone = () => {
      element.removeEventListener('seeked', onDone);
      element.removeEventListener('error', onDone);
      resolve();
    };

    element.addEventListener('seeked', onDone);
    element.addEventListener('error', onDone);
    picture.seek(timeSeconds);
  });

  if (!element.error) {
    await picture.whenShown();
  }
}

/**
 * Settles as the promise does, or rejects with the reason of the signal when
 * it aborts first.
 */
export function untilAborted<T>(
  promise: Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (!signal) {
    return promise;
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);

    if (signal.aborted) {
      onAbort();
      return;
    }

    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}
