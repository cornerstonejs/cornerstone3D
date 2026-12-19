import isChromium from '../../../utilities/isChromium';

/** @internal */
export function setVideoTime(
  element: HTMLVideoElement,
  seconds: number,
  fps: number
): void {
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
