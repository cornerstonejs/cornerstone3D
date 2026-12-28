import isChromium from '../../../utilities/isChromium';
import { getSeekTimeSeconds } from '../../../utilities/VideoUtilities';

/**
 * Seeks a video element to the frame of a time.
 *
 * @internal
 */
export function setVideoTime(
  element: HTMLVideoElement,
  timeSeconds: number,
  fps: number
): void {
  const seconds = getSeekTimeSeconds(timeSeconds, fps);
  const leavingLastFrame =
    element.paused &&
    seconds < element.currentTime &&
    (element.duration - element.currentTime) * fps <= 1.5;

  element.currentTime = seconds;

  // On Android Chromium, a paused seek back from the last decoded frame
  // can end at duration or stall with loop enabled. Supersede the pending
  // seek in the same turn, at the exact same time, before it emits events.
  if (
    leavingLastFrame &&
    element.seeking &&
    isChromium() &&
    /\bAndroid\b/i.test(navigator.userAgent)
  ) {
    element.currentTime = seconds;
  }
}
