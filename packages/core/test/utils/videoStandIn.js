import VideoViewport from '../../src/RenderingEngine/Viewports/Video/VideoViewport';

/** The size, the frame rate and the number of frames of each stand-in video. */
export const VIDEO = { width: 200, height: 100, fps: 10, frames: 50 };

/** The size of the viewport in CSS pixels until `resizeTo` changes it. */
export const PANE = { width: 400, height: 300 };

/** The display set ids of two videos. */
export const FIRST =
  'wadors:https://server/studies/1/series/2/instances/1/frames/1';
export const SECOND =
  'wadors:https://server/studies/1/series/2/instances/2/frames/1';

/** The image id of a frame of a video. */
export const frameId = (displaySetId, frameNumber) =>
  displaySetId.replace(/\d+$/, String(frameNumber));

const urlOf = (displaySetId) =>
  `https://server/${displaySetId === FIRST ? 'first' : 'second'}.mp4`;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Waits until the browser has drawn, and the clock of a video was followed. */
export async function animationFrames(count = 2) {
  for (let frame = 0; frame < count; frame++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

/**
 * Gives a jsdom video element what a loaded video has. A write of
 * `currentTime` is a seek, which ends with `seeked` in a later task, as in a
 * browser, or at `landSeek` while `holdSeeks` is set. The element has no
 * `requestVideoFrameCallback`, so its clock names the frame of playback.
 */
function standInForVideo(video) {
  const { width, height, fps, frames } = VIDEO;
  const state = { time: 0, paused: true, seeking: false, ended: false };
  const fire = (type) => video.dispatchEvent(new Event(type));
  const duration = frames / fps;
  const controls = {
    /** The times of the seeks, in seconds. */
    seeks: [],
    holdSeeks: false,
    landSeek() {
      if (state.seeking) {
        state.seeking = false;
        fire('seeked');
      }
    },
    /** Moves the clock into a frame, before the page hears of it. */
    clockTo(frameNumber) {
      state.time = (frameNumber - 0.5) / fps;
    },
    /** Plays up to a frame, which the browser then draws. */
    async playTo(frameNumber) {
      controls.clockTo(frameNumber);
      await animationFrames();
    },
    /** Ends a video that does not loop. */
    async end() {
      Object.assign(state, { time: duration, paused: true, ended: true });
      fire('pause');
      fire('ended');
      await animationFrames();
    },
  };
  const readers = {
    videoWidth: () => width,
    videoHeight: () => height,
    duration: () => duration,
    readyState: () => 4,
    networkState: () => 1,
    seekable: () => ({ length: 1, start: () => 0, end: () => duration }),
    paused: () => state.paused,
    seeking: () => state.seeking,
    ended: () => state.ended,
  };

  Object.entries(readers).forEach(([name, get]) =>
    Object.defineProperty(video, name, { get })
  );
  Object.defineProperty(video, 'currentTime', {
    get: () => state.time,
    set: (time) => {
      Object.assign(state, { time, seeking: true, ended: false });
      controls.seeks.push(time);
      setTimeout(() => {
        fire('seeking');
        if (!controls.holdSeeks) {
          controls.landSeek();
        }
      }, 0);
    },
  });
  video.play = async () => {
    Object.assign(state, { paused: false, ended: false });
    fire('play');
  };
  video.pause = () => {
    if (!state.paused) {
      state.paused = true;
      setTimeout(() => fire('pause'), 0);
    }
  };
  video.load = () => undefined;
  video.standIn = controls;
}

/**
 * Makes a video viewport in the document as the rendering engine does: a layer
 * with the canvas and the SVG layer of the tools. Its videos are `FIRST` and
 * `SECOND`. `metadata` replaces parts of the metadata of both, as the spacing.
 * `ViewportClass` is the class of an application that extends the viewport.
 */
export function createVideoPane({
  defaultOptions,
  metadata,
  ViewportClass = VideoViewport,
} = {}) {
  const element = document.createElement('div');
  const layer = document.createElement('div');
  const canvas = document.createElement('canvas');
  const drawings = document.createElementNS(
    'http://www.w3.org/2000/svg',
    'svg'
  );
  const size = { ...PANE };

  [element, layer, canvas].forEach((node) => {
    Object.defineProperty(node, 'clientWidth', { get: () => size.width });
    Object.defineProperty(node, 'clientHeight', { get: () => size.height });
    node.getBoundingClientRect = () =>
      new DOMRect(0, 0, size.width, size.height);
  });
  layer.append(canvas, drawings);
  element.append(layer);
  document.body.append(element);

  const viewport = new ViewportClass({
    id: 'video',
    element,
    canvas,
    renderingEngineId: 'renderingEngine',
    defaultOptions,
    dataProvider: {
      load: async (id) => ({
        id,
        type: 'video',
        renderedUrl: urlOf(id),
        fps: VIDEO.fps,
        numberOfFrames: VIDEO.frames,
        frameRange: [1, VIDEO.frames],
        modality: 'XC',
        metadata: {
          bitsAllocated: 8,
          numberOfComponents: 3,
          origin: [0, 0, 0],
          rows: VIDEO.height,
          columns: VIDEO.width,
          direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          dimensions: [VIDEO.width, VIDEO.height, 1],
          spacing: [0.5, 0.5, 1],
          hasPixelSpacing: true,
          numVoxels: VIDEO.width * VIDEO.height,
          imagePlaneModule: { frameOfReferenceUID: `frame of ${id}` },
          ...metadata,
        },
      }),
    },
  });

  /** Runs a mount, and loads each video element that it makes. */
  async function whileLoading(mount) {
    let finished = false;
    const result = mount().finally(() => {
      finished = true;
    });

    result.catch(() => undefined);

    while (!finished) {
      await settle();
      element.querySelectorAll('video').forEach((video) => {
        if (!video.standIn) {
          standInForVideo(video);
          video.dispatchEvent(new Event('loadedmetadata'));
        }
      });
    }

    return result;
  }

  return {
    viewport,
    element,
    canvas,
    drawings,
    setDisplaySets: (...entries) =>
      whileLoading(() => viewport.setDisplaySets(...entries)),
    addDisplaySet: (displaySetId, options) =>
      whileLoading(() => viewport.addDisplaySet(displaySetId, options)),
    /** The video element that shows a video. */
    videoOf: (displaySetId = FIRST) =>
      Array.from(element.querySelectorAll('video')).find(
        ({ src }) => src === urlOf(displaySetId)
      ),
    /** Gives the viewport another size, and tells it as the engine does. */
    resizeTo(width, height) {
      Object.assign(size, { width, height });
      viewport.resizeForRenderingEngine();
    },
    /** The details of the events of a type from now on. */
    recordEvents(type) {
      const details = [];

      element.addEventListener(type, ({ detail }) => details.push(detail));

      return details;
    },
    close() {
      viewport.destroy();
      element.remove();
    },
  };
}
