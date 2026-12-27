import {
  utilities as csUtils,
  getEnabledElement,
  cache,
  Enums,
} from '@cornerstonejs/core';

import type { Types, VideoViewport } from '@cornerstonejs/core';
import CINE_EVENTS from './events';
import { addToolState, getToolState } from './state';
import type { CINETypes } from '../../types';
import {
  drawsFromVolume,
  getViewportDrawing,
} from '../../internal/viewportDrawing';

const cs3dLogger = csUtils.logger.toolsLog.getLogger('utilities.cine.playClip');

const { ViewportStatus } = Enums;
const { triggerEvent } = csUtils;

const debounced = true;
// Only unpinned panes share a playback clock. Keep the volume object so a
// replacement with the same ID cannot inherit a running clock.
export const playing = new Map<
  CINETypes.ToolData,
  {
    viewport: Types.IViewport;
    sharedVolume?: Types.IDynamicImageVolume;
    stopVideo?: () => void;
  }
>();

type StopClipOptions = {
  stopDynamicCine: boolean;
  viewportId?: string;
};

/**
 * Starts playing a clip or adjusts an already playing clip. Each option holds
 * until another call on the same viewport gives it, also after `stopClip`.
 * `framesPerSecond` is optional and defaults to a video's own rate or 30 for a
 * stack of images. The clip plays backwards with `reverse` or with a negative
 * `framesPerSecond`.
 * @param element - HTML Element
 * @param playClipOptions - The options that this call sets
 */
function playClip(
  element: HTMLDivElement,
  playClipOptions: CINETypes.PlayClipOptions
): void {
  let playClipTimeouts;
  let playClipIsTimeVarying;

  if (element === undefined) {
    throw new Error('playClip: element must not be undefined');
  }

  const enabledElement = getEnabledElement(element);

  if (!enabledElement) {
    throw new Error(
      'playClip: element must be a valid Cornerstone enabled element'
    );
  }

  playClipOptions ??= {};
  const { viewport } = enabledElement;
  let playClipData = getToolState(element);
  const dynamicEnabled =
    playClipOptions.dynamicCineEnabled ??
    playClipData?.dynamicCineEnabled ??
    true;
  const volume = dynamicEnabled ? dynamicVolumeOf(viewport) : undefined;
  const independent = !!volume && ownGroup(viewport, volume) !== undefined;
  const sharedVolume = independent ? undefined : volume;
  const playClipContext = volume
    ? _createDynamicVolumeViewportCinePlayContext(viewport, volume)
    : _createSliceCinePlayContext(
        viewport,
        playClipOptions.waitForRendered ?? playClipData?.waitForRendered ?? 30
      );
  if (sharedVolume) stopVolume(sharedVolume);

  if (!playClipData) {
    playClipData = {
      intervalId: undefined,
      framesPerSecond: 30,
      lastFrameTimeStamp: undefined,
      ignoreFrameTimeVector: false,
      usingFrameTimeVector: false,
      frameTimeVector: undefined,
      speed: 1,
      reverse: false,
      loop: true,
      bounce: false,
    };
    addToolState(element, playClipData);
  } else {
    _stopClipWithData(playClipData);
  }

  _takeOptions(playClipData, playClipOptions);
  playClipData.dynamicCineEnabled = dynamicEnabled;
  playing.set(playClipData, { viewport, sharedVolume });

  const isVideo = getViewportDrawing(viewport) === 'video';

  if (isVideo && !playClipData.ignoreFrameTimeVector) {
    // No call gave a rate, so the video plays at its own.
    playClipData.framesPerSecond =
      (viewport as VideoViewport).getFrameRate?.() ||
      playClipData.framesPerSecond;
  }

  // Determine if frame time vector should be used instead of a fixed frame rate...
  if (
    playClipData.ignoreFrameTimeVector !== true &&
    playClipData.frameTimeVector &&
    playClipData.frameTimeVector.length === playClipContext.numScrollSteps &&
    playClipContext.frameTimeVectorEnabled
  ) {
    const { timeouts, isTimeVarying } = _getPlayClipTimeouts(
      playClipData.frameTimeVector,
      playClipData.speed
    );

    playClipTimeouts = timeouts;
    playClipIsTimeVarying = isTimeVarying;
  }

  // This function encapsulates the frame rendering logic...
  const playClipAction = () => {
    // Changing data, replacing a viewport, or moving between a local and
    // shared clock ends this clip. A stale timer never changes the new data.
    if (
      getEnabledElement(element)?.viewport !== viewport ||
      (volume &&
        (dynamicVolumeOf(viewport) !== volume ||
          independent !== (ownGroup(viewport, volume) !== undefined)))
    ) {
      _stopClipWithData(playClipData);
      return;
    }
    const { numScrollSteps, currentStepIndex } = playClipContext;
    let newStepIndex = currentStepIndex + (playClipData.reverse ? -1 : 1);
    const outOfRange = newStepIndex < 0 || newStepIndex >= numScrollSteps;

    if (outOfRange) {
      if (playClipData.bounce) {
        playClipData.reverse = !playClipData.reverse;
        newStepIndex = currentStepIndex + (playClipData.reverse ? -1 : 1);

        newStepIndex = Math.max(0, Math.min(numScrollSteps - 1, newStepIndex));
      } else if (!playClipData.loop) {
        _stopClipWithData(playClipData);
        triggerEvent(element, CINE_EVENTS.CLIP_STOPPED, { element });
        return;
      } else {
        newStepIndex = playClipData.reverse ? numScrollSteps - 1 : 0;
      }
    }

    const delta = newStepIndex - currentStepIndex;

    if (delta) {
      try {
        playClipContext.scroll(delta);
      } catch (e) {
        cs3dLogger.warn('Play clip not scrolling', e);
        _stopClipWithData(playClipData);
        triggerEvent(element, CINE_EVENTS.CLIP_STOPPED, { element });
      }
    }
  };

  if (isVideo && !playClipData.reverse && !playClipData.bounce) {
    // Forward playback belongs to the decoder. A seek on each timer tick
    // interrupts playback before the next frame can be presented.
    playVideo(
      element,
      viewport as VideoViewport,
      playClipData,
      playClipOptions
    );
  } else if (playClipContext.play) {
    playClipData.framesPerSecond = playClipContext.play(
      playClipOptions.framesPerSecond
    );

    // If playClipTimeouts array is available, not empty and its elements are NOT uniform ...
    // ... (at least one timeout is different from the others), use alternate setTimeout implementation
  } else if (
    playClipTimeouts &&
    playClipTimeouts.length > 0 &&
    playClipIsTimeVarying
  ) {
    const clip = playing.get(playClipData);
    const waitForNextFrame = () => {
      playClipData.intervalId = window.setTimeout(() => {
        playClipAction();
        // The action can end this clip, and its events can start another one.
        if (playing.get(playClipData) === clip) {
          waitForNextFrame();
        }
      }, playClipTimeouts[playClipContext.currentStepIndex]);
    };

    playClipData.usingFrameTimeVector = true;
    waitForNextFrame();
  } else {
    // ... otherwise user setInterval implementation which is much more efficient.
    playClipData.usingFrameTimeVector = false;
    playClipData.intervalId = window.setInterval(
      playClipAction,
      // The timeouts of a uniform vector are all the same
      playClipTimeouts?.[0] > 0
        ? playClipTimeouts[0]
        : 1000 / Math.abs(playClipData.framesPerSecond)
    );
  }

  const eventDetail = {
    element,
  };

  triggerEvent(element, CINE_EVENTS.CLIP_STARTED, eventDetail);
}

/**
 * Takes over the options of a call. An option that the call leaves out keeps
 * the value of the last call.
 */
function _takeOptions(
  data: CINETypes.ToolData,
  options: CINETypes.PlayClipOptions
) {
  const framesPerSecond = Number(options.framesPerSecond);
  const hasRate = framesPerSecond < 0 || framesPerSecond > 0;

  data.speed = options.frameTimeVectorSpeedMultiplier ?? data.speed;
  data.loop = options.loop ?? data.loop;
  data.bounce = options.bounce ?? data.bounce;
  data.waitForRendered = options.waitForRendered ?? data.waitForRendered;

  if (options.frameTimeVector) {
    data.frameTimeVector = options.frameTimeVector;
    data.ignoreFrameTimeVector = false;
  }

  if (options.reverse !== undefined) {
    data.reverseOption = options.reverse;
    // `reverse: false` also ends the direction of an earlier negative rate.
    data.framesPerSecond = Math.abs(data.framesPerSecond);
  }

  if (hasRate) {
    data.framesPerSecond = framesPerSecond;
    // If framesPerSecond is given, frameTimeVector will be ignored...
    data.ignoreFrameTimeVector = true;
  }

  // A bounce turns the direction, so each call starts in that of the options.
  data.reverse = !!data.reverseOption || data.framesPerSecond < 0;
}

function playVideo(
  element: HTMLDivElement,
  video: VideoViewport,
  data: CINETypes.ToolData,
  options: CINETypes.PlayClipOptions
) {
  const clip = playing.get(data);
  const nativeRate = video.getFrameRate();
  const source = video.getSourceDisplaySetId();
  if (nativeRate > 0) {
    video.setPlaybackRate(data.framesPerSecond / nativeRate);
  }
  if (options.loop !== undefined) {
    video.setDisplaySetAppearance(source, { loop: options.loop });
  }
  // A frame step, the end of the stream or a failed play request can
  // pause the media independently of stopClip. Ignore an older request
  // that settled after a speed change or a restart.
  const onPause = () => {
    if (playing.get(data) === clip && !video.isPlaying()) {
      _stopClipWithData(data);
      triggerEvent(element, CINE_EVENTS.CLIP_STOPPED, { element });
    }
  };
  element.addEventListener('pause', onPause, true);
  element.addEventListener(Enums.Events.DISPLAY_SETS_CHANGED, onPause);
  clip.stopVideo = () => {
    element.removeEventListener('pause', onPause, true);
    element.removeEventListener(Enums.Events.DISPLAY_SETS_CHANGED, onPause);
    if (video.getSourceDisplaySetId() === source && video.isPlaying()) {
      video.pause();
    }
  };
  void video.play().then(onPause);
}

/**
 * Stops an already playing clip.
 * @param element - HTML Element
 */
function stopClip(
  element: HTMLDivElement,
  options = {} as StopClipOptions
): void {
  let data = getToolState(element);
  // Older callers can stop a disabled viewport by ID alone if unambiguous.
  if (!data && options.viewportId && !element) {
    const matches = [...playing].filter(
      ([, clip]) => clip.viewport.id === options.viewportId
    );
    if (matches.length === 1) data = matches[0][0];
  }
  if (data) _stopClipWithData(data);
  const viewport = element && getEnabledElement(element)?.viewport;
  if (viewport && options.stopDynamicCine !== false) {
    const volume = dynamicVolumeOf(viewport);
    if (volume && ownGroup(viewport, volume) === undefined) stopVolume(volume);
  }
}

function stopVolume(volume: Types.IDynamicImageVolume) {
  for (const [data, clip] of playing) {
    if (clip.sharedVolume === volume) _stopClipWithData(data);
  }
}

/**
 * [private] Turns a Frame Time Vector (0018,1065) array into a normalized array of timeouts. Each element
 * ... of the resulting array represents the amount of time each frame will remain on the screen.
 * @param vector - A Frame Time Vector (0018,1065) as specified in section C.7.6.5.1.2 of DICOM standard.
 * @param speed - A speed factor which will be applied to each element of the resulting array.
 * @returns An array with timeouts for each animation frame.
 */
function _getPlayClipTimeouts(vector: number[], speed: number) {
  let i;
  let sample;
  let delay;
  let sum = 0;
  const limit = vector.length;
  const timeouts = [];

  // Initialize time varying to false
  let isTimeVarying = false;

  if (typeof speed !== 'number' || speed <= 0) {
    speed = 1;
  }

  // First element of a frame time vector must be discarded
  for (i = 1; i < limit; i++) {
    // eslint-disable-next-line no-bitwise
    delay = (Number(vector[i]) / speed) | 0; // Integral part only
    timeouts.push(delay);
    if (i === 1) {
      // Use first item as a sample for comparison
      sample = delay;
    } else if (delay !== sample) {
      isTimeVarying = true;
    }

    sum += delay;
  }

  if (timeouts.length > 0) {
    if (isTimeVarying) {
      // If it's a time varying vector, make the last item an average...
      // eslint-disable-next-line no-bitwise
      delay = (sum / timeouts.length) | 0;
    } else {
      delay = timeouts[0];
    }

    timeouts.push(delay);
  }

  return { timeouts, isTimeVarying };
}

/**
 * [private] Performs the heavy lifting of stopping an ongoing animation.
 * @param element - HTML Element
 * @param playClipData - The data from playClip that needs to be stopped.
 */
function _stopClipWithData(playClipData) {
  const clip = playing.get(playClipData);
  playing.delete(playClipData);
  clip?.stopVideo?.();
  const id = playClipData.intervalId;

  if (typeof id !== 'undefined') {
    playClipData.intervalId = undefined;
    if (playClipData.usingFrameTimeVector) {
      clearTimeout(id);
    } else {
      clearInterval(id);
    }
  }
}

/** The first dynamic source or overlay, including PET over a static CT. */
function dynamicVolumeOf(
  viewport: Types.IViewport & {
    getVolumeIds?: () => string[];
    getVolumeId?: () => string;
  }
): Types.IDynamicImageVolume | undefined {
  if (!drawsFromVolume(viewport)) return;
  for (const id of viewport.getVolumeIds?.() ?? [viewport.getVolumeId?.()]) {
    const volume = id && cache.getVolume(id);
    if (volume?.isDynamicVolume?.()) return volume as Types.IDynamicImageVolume;
  }
}

export function ownGroup(
  viewport: Types.IViewport,
  volume: Types.IDynamicImageVolume
) {
  const n = (viewport.getViewState?.() as { dimensionGroupNumber?: number })
    ?.dimensionGroupNumber;
  if (Number.isInteger(n) && n >= 1 && n <= volume.numDimensionGroups) return n;
}

function _createDynamicVolumeViewportCinePlayContext(
  viewport: Types.IViewport,
  volume: Types.IDynamicImageVolume
): CINETypes.CinePlayContext {
  return {
    get numScrollSteps(): number {
      return volume.numDimensionGroups;
    },
    get currentStepIndex(): number {
      // Convert 1-based dimensionGroupNumber to 0-based index for consistency
      return (ownGroup(viewport, volume) ?? volume.dimensionGroupNumber) - 1;
    },
    get frameTimeVectorEnabled(): boolean {
      // Looping though time does not uses frameTimeVector
      return false;
    },
    scroll(delta: number): void {
      const current = ownGroup(viewport, volume);
      if (current === undefined) volume.scroll(delta);
      else viewport.setViewState({ dimensionGroupNumber: current + delta });
    },
  };
}

/**
 * Cine play context for every viewport, unless the clip plays the dimension
 * groups of a dynamic volume. Both stack-mode and
 * volume-mode viewports advance through frames/slices via the semantic
 * getNumberOfSlices/getSliceIndex API and csUtils.scroll. Frame-time-vector
 * playback applies only in stack mode (acquired multi-frame); volume reformat
 * cine uses a fixed frame rate. A viewport that has no `getNumberOfSlices`,
 * as a next ECG viewport, has one step, so a clip on it scrolls nothing.
 */
function _createSliceCinePlayContext(
  viewport,
  waitForRendered: number
): CINETypes.CinePlayContext {
  return {
    get numScrollSteps(): number {
      return viewport.getNumberOfSlices?.() ?? 1;
    },
    get currentStepIndex(): number {
      return viewport.getSliceIndex();
    },
    get frameTimeVectorEnabled(): boolean {
      // Frame-time-vector timing applies only to acquired multi-frame image-id
      // stacks. Only stack-mode viewports report 'stack' here (volume,
      // video, ecg, wsi return other modes), so this intentionally disables
      // frame-time-vector playback for every non-stack viewport family.
      return getViewportDrawing(viewport) === 'stack';
    },
    waitForRenderedCount: 0,
    scroll(delta: number): void {
      const status = viewport.viewportStatus;
      if (
        this.waitForRenderedCount <= waitForRendered &&
        status !== undefined &&
        status !== ViewportStatus.RENDERED
      ) {
        this.waitForRenderedCount++;
        return;
      }
      this.waitForRenderedCount = 0;
      csUtils.scroll(viewport, { delta, debounceLoading: debounced });
    },
  };
}

export { playClip, stopClip };
