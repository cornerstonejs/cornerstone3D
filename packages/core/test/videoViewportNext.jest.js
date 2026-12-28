import {
  describe,
  it,
  expect,
  afterEach,
  beforeEach,
  jest,
} from '@jest/globals';
import VideoViewport from '../src/RenderingEngine/Viewports/Video/VideoViewport';
import {
  frameNumberToTimeSeconds,
  timeSecondsToFrameNumber,
} from '../src/utilities/VideoUtilities';
import { Enums, metaData, utilities, viewportProjection } from '../src/index';

const WIDTH = 400;
const HEIGHT = 300;
const VIDEO_WIDTH = 200;
const VIDEO_HEIGHT = 100;
const FPS = 10;
const FRAMES = 50;
const VIDEO_ID =
  'wadors:https://server/studies/1/series/2/instances/3/frames/1';

/** The geometry of the test video, as `getVideoImageDataMetadata` makes it. */
const metadata = {
  bitsAllocated: 8,
  numberOfComponents: 3,
  origin: [0, 0, 0],
  rows: VIDEO_HEIGHT,
  columns: VIDEO_WIDTH,
  direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  dimensions: [VIDEO_WIDTH, VIDEO_HEIGHT, 1],
  spacing: [1, 1, 1],
  hasPixelSpacing: false,
  numVoxels: VIDEO_WIDTH * VIDEO_HEIGHT,
  imagePlaneModule: {},
};

/**
 * Gives a jsdom video element what a loaded video has: a size, a duration,
 * a current time, and play and pause that change `paused`.
 */
function stubVideoElement(video) {
  let paused = true;

  Object.defineProperty(video, 'videoWidth', { value: VIDEO_WIDTH });
  Object.defineProperty(video, 'videoHeight', { value: VIDEO_HEIGHT });
  Object.defineProperty(video, 'duration', { value: FRAMES / FPS });
  Object.defineProperty(video, 'readyState', { value: 4 });
  Object.defineProperty(video, 'currentTime', { value: 0, writable: true });
  Object.defineProperty(video, 'paused', { get: () => paused });
  video.play = jest.fn(() => {
    paused = false;

    return Promise.resolve();
  });
  video.pause = jest.fn(() => {
    paused = true;
  });
}

/** Waits for the queued promise callbacks and one timer turn. */
function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function nextAnimationFrame() {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

/**
 * Makes a direct next video viewport on an element of a known size, with the
 * default options given, and mounts the test video with the real HTML video
 * render path.
 */
async function createViewport(
  entry = { displaySetId: VIDEO_ID },
  defaultOptions = undefined
) {
  const element = document.createElement('div');

  Object.defineProperty(element, 'clientWidth', { value: WIDTH });
  Object.defineProperty(element, 'clientHeight', { value: HEIGHT });
  document.body.appendChild(element);

  const viewport = new VideoViewport({
    id: 'video',
    element,
    renderingEngineId: 'renderingEngine',
    defaultOptions,
    dataProvider: {
      load: async (id) => ({
        id,
        type: 'video',
        renderedUrl: 'https://server/video.mp4',
        fps: FPS,
        numberOfFrames: FRAMES,
        frameRange: [1, FRAMES],
        modality: 'XC',
        metadata,
      }),
    },
  });
  const mounted = viewport.setDisplaySets(entry);

  await flush();

  const video = element.querySelector('video');

  stubVideoElement(video);
  video.dispatchEvent(new Event('loadedmetadata'));
  await mounted;

  return { viewport, element, video };
}

describe('Next video viewport', () => {
  let viewport;
  let element;
  let video;

  beforeEach(async () => {
    ({ viewport, element, video } = await createViewport());
  });

  afterEach(() => {
    viewport.destroy();
    element.remove();
  });

  it('gives view references with the view plane normal, the view up and the focal point', () => {
    const reference = viewport.getViewReference();
    const camera = viewport.getResolvedView().toICamera();

    expect(reference.viewPlaneNormal).toEqual([0, 0, 1]);
    expect(reference.viewUp).toEqual(camera.viewUp);
    expect(reference.cameraFocalPoint).toEqual(camera.focalPoint);
  });

  it('sees a reference saved with its view plane normal and not one with another', () => {
    const reference = viewport.getViewReference();

    expect(
      viewport.isReferenceViewable({
        ...reference,
        viewPlaneNormal: [0, 0, 1],
      })
    ).toBe(true);
    expect(
      viewport.isReferenceViewable({
        ...reference,
        viewPlaneNormal: [1, 0, 0],
      })
    ).toBe(false);
  });

  it('fires NEW_IMAGE for each new frame while it plays, and no STACK_NEW_IMAGE', async () => {
    const newImage = jest.fn();
    const stackNewImage = jest.fn();

    element.addEventListener(Enums.Events.NEW_IMAGE, newImage);
    element.addEventListener('CORNERSTONE_STACK_NEW_IMAGE', stackNewImage);

    await viewport.play();
    video.currentTime = 1.5;
    await nextAnimationFrame();
    await nextAnimationFrame();
    viewport.pause();

    expect(newImage).toHaveBeenCalled();
    expect(newImage.mock.calls.at(-1)[0].detail).toEqual({
      cause: 'navigation',
      viewportId: 'video',
      renderingEngineId: 'renderingEngine',
      displaySetId: VIDEO_ID,
      sliceIndex: 15,
      numberOfSlices: FRAMES,
      imageId: viewport.getCurrentImageId(),
      image: undefined,
    });
    expect(viewport.getCurrentImageIdIndex()).toBe(15);
    expect(viewport.getNumberOfSlices()).toBe(FRAMES);
    expect(typeof viewport.getCurrentImageId()).toBe('string');
    expect(stackNewImage).not.toHaveBeenCalled();
  });

  it('keeps the frame that spans the current time until the following frame starts', () => {
    expect(timeSecondsToFrameNumber(0.945, 8)).toBe(8);
    expect(timeSecondsToFrameNumber(1, 8)).toBe(9);
    for (const fps of [24, 29.97, 30]) {
      for (const frame of [2, 12, 32, 64, 1234]) {
        const time = frameNumberToTimeSeconds(frame, fps);
        expect(timeSecondsToFrameNumber(time, fps)).toBe(frame);
      }
    }
  });

  it('steps across a frame boundary even when less than half a frame remains', () => {
    video.currentTime = 0.895;
    viewport.scroll(1);
    // The middle of the frame, away from the rounding at its two ends.
    expect(video.currentTime).toBeCloseTo(0.95, 9);
    expect(viewport.getFrameNumber()).toBe(10);
    viewport.scroll(-1);
    expect(video.currentTime).toBeCloseTo(0.85, 9);
  });

  it('reports the paused frame once even between animation frames', async () => {
    await viewport.play();
    const indices = [];
    element.addEventListener(Enums.Events.NEW_IMAGE, (event) =>
      indices.push(event.detail.sliceIndex)
    );
    video.currentTime = 0.895;
    viewport.pause();
    expect(viewport.getFrameNumber()).toBe(9);
    expect(indices).toEqual([8]);
    video.dispatchEvent(new Event('pause'));
    expect(indices).toEqual([8]);
    video.currentTime = 1.1;
    video.dispatchEvent(new Event('pause'));
    expect(indices).toEqual([8, 11]);
  });

  it('applies playback rates within the range of the media element', () => {
    expect(viewport.getSourceDisplaySetId()).toBe(VIDEO_ID);
    viewport.setPlaybackRate(0.01);
    expect(video.playbackRate).toBe(1 / 16);
    viewport.setPlaybackRate(30);
    expect(video.playbackRate).toBe(16);
    viewport.setPlaybackRate(1.5);
    expect(video.playbackRate).toBe(1.5);
  });

  it('does not expose or cache the previous pixels under a pending seek target', () => {
    Object.defineProperty(video, 'seeking', { value: false, writable: true });
    const read = jest.fn(() => ({
      data: new Uint8ClampedArray(VIDEO_WIDTH * VIDEO_HEIGHT * 4).fill(
        video.seeking ? 17 : 82
      ),
    }));
    const canvas = jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({
        drawImage: jest.fn(),
        getImageData: read,
      });
    try {
      // A browser reports the target time before it decodes that frame.
      video.currentTime = 2;
      video.seeking = true;
      const pending = viewport.getImageData();
      expect(pending.scalarData).toHaveLength(0);
      expect(pending.voxelManager).toBeUndefined();
      expect(read).not.toHaveBeenCalled();

      video.seeking = false;
      video.dispatchEvent(new Event('seeked'));
      const decoded = viewport.getImageData();
      expect(decoded.scalarData[0]).toBe(82);
      expect(decoded.voxelManager).toBeDefined();
      expect(viewport.getImageData().scalarData).toBe(decoded.scalarData);
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      canvas.mockRestore();
    }
  });

  it('fires NEW_IMAGE once after a seek, and no STACK_NEW_IMAGE', () => {
    const newImage = jest.fn();
    const stackNewImage = jest.fn();

    element.addEventListener(Enums.Events.NEW_IMAGE, newImage);
    element.addEventListener('CORNERSTONE_STACK_NEW_IMAGE', stackNewImage);
    video.currentTime = 2;
    video.dispatchEvent(new Event('seeked'));

    expect(newImage).toHaveBeenCalledTimes(1);
    expect(newImage.mock.calls[0][0].detail).toEqual({
      cause: 'navigation',
      viewportId: 'video',
      renderingEngineId: 'renderingEngine',
      displaySetId: VIDEO_ID,
      sliceIndex: 20,
      numberOfSlices: FRAMES,
      imageId: viewport.getCurrentImageId(),
      image: undefined,
    });
    expect(stackNewImage).not.toHaveBeenCalled();
  });

  it('opens on the frame number of the display set options', async () => {
    const opened = await createViewport({
      displaySetId: VIDEO_ID,
      options: { frameNumber: 12 },
    });

    expect(opened.viewport.getFrameNumber()).toBe(12);
    opened.viewport.destroy();
    opened.element.remove();
  });
});

describe('Pan of the next video viewport', () => {
  let viewport;
  let element;

  beforeEach(async () => {
    ({ viewport, element } = await createViewport());
  });

  afterEach(() => {
    viewport.destroy();
    element.remove();
  });

  /**
   * Moves the view as PanTool does on a viewport without a camera: it adds
   * the canvas delta of the mouse to `getPan` and sets the sum.
   */
  function dragBy(delta) {
    const pan = viewport.getPan();

    viewport.setPan([pan[0] + delta[0], pan[1] + delta[1]]);
  }

  function expectMovedBy(world, before, delta) {
    const after = viewport.worldToCanvas(world);

    expect(after[0] - before[0]).toBeCloseTo(delta[0], 6);
    expect(after[1] - before[1]).toBeCloseTo(delta[1], 6);
  }

  it('starts with no pan, as the planar viewport', () => {
    expect(viewport.getPan()[0]).toBeCloseTo(0, 6);
    expect(viewport.getPan()[1]).toBeCloseTo(0, 6);
  });

  it('moves the picture with the mouse at any rotation and zoom', () => {
    const world = [50, 40, 0];
    const delta = [12, -7];

    [
      { rotation: 0 },
      { rotation: 90 },
      { rotation: 30 },
      { rotation: 270, scale: 1.5 },
    ].forEach((viewState) => {
      viewport.setViewState(viewState);

      const before = viewport.worldToCanvas(world);

      dragBy(delta);
      expectMovedBy(world, before, delta);
    });
  });

  it('gives back the pan that it was set to', () => {
    viewport.setViewState({ rotation: 90, scale: 2 });
    viewport.setPan([30, -20]);

    expect(viewport.getPan()[0]).toBeCloseTo(30, 6);
    expect(viewport.getPan()[1]).toBeCloseTo(-20, 6);
  });

  /** The zoom and the pan of the viewport from the projection service. */
  function zoomPan() {
    return viewportProjection.getFraming(viewport, {
      selector: { zoom: true, pan: true },
    });
  }

  it('starts with no pan in the projection service', () => {
    expect(zoomPan().zoom).toBeCloseTo(1, 6);
    expect(zoomPan().pan[0]).toBeCloseTo(0, 6);
    expect(zoomPan().pan[1]).toBeCloseTo(0, 6);
  });

  it('gives the pan of the members in the projection service, divided by the zoom', () => {
    viewport.setViewState({ rotation: 90, scale: 2 });
    viewport.setPan([30, -20]);

    expect(zoomPan().zoom).toBeCloseTo(2, 6);
    expect(zoomPan().pan[0]).toBeCloseTo(15, 6);
    expect(zoomPan().pan[1]).toBeCloseTo(-10, 6);
  });

  it('moves the picture by a pan of the projection service at any rotation and zoom, and the members follow', () => {
    const world = [50, 40, 0];
    const delta = [12, -7];

    [
      { rotation: 0 },
      { rotation: 90 },
      { rotation: 30 },
      { rotation: 270, scale: 1.5 },
    ].forEach((viewState) => {
      viewport.setViewState(viewState);

      const before = viewport.worldToCanvas(world);
      const { pan, zoom } = zoomPan();
      const memberPan = viewport.getPan();

      viewport.setViewState(
        viewportProjection.withFraming(viewport, {
          pan: [pan[0] + delta[0] / zoom, pan[1] + delta[1] / zoom],
        })
      );

      expectMovedBy(world, before, delta);
      expect(viewport.getPan()[0]).toBeCloseTo(memberPan[0] + delta[0], 6);
      expect(viewport.getPan()[1]).toBeCloseTo(memberPan[1] + delta[1], 6);
      expect(viewport.getViewState().rotation).toBe(viewState.rotation);
    });
  });

  it('sets a zoom and a pan of the projection service in one patch', () => {
    viewport.setViewState({ rotation: 30 });
    viewport.setViewState(
      viewportProjection.withFraming(viewport, { zoom: 2, pan: [8, -4] })
    );

    expect(zoomPan().zoom).toBeCloseTo(2, 6);
    expect(zoomPan().pan[0]).toBeCloseTo(8, 6);
    expect(zoomPan().pan[1]).toBeCloseTo(-4, 6);
    expect(viewport.getPan()[0]).toBeCloseTo(16, 6);
    expect(viewport.getPan()[1]).toBeCloseTo(-8, 6);
  });

  it('gives the pan in pixels of the canvas now in the metrics of its snapshot, and only the keys of a selector', () => {
    viewport.setViewState({ rotation: 30 });
    viewport.setViewFraming({ zoom: 2, pan: [8, -4] });

    const { metrics } = viewportProjection.get(viewport);

    expect(metrics.canvasPan[0]).toBeCloseTo(16, 6);
    expect(metrics.canvasPan[1]).toBeCloseTo(-8, 6);
    expect(metrics).not.toHaveProperty('pan');
    expect(metrics).not.toHaveProperty('rawPan');
    expect(viewport.getViewFraming({ zoom: true })).toEqual({
      zoom: expect.closeTo(2, 6),
    });
    expect(viewport.getViewFraming({ flipHorizontal: true })).toEqual({});
  });
});

describe('A framing copied between two next video viewports', () => {
  it('keeps the frame on display of the viewport it is written to', async () => {
    const left = await createViewport();
    const right = await createViewport();

    try {
      left.viewport.setViewFraming({ zoom: 2, pan: [8, -4] });
      right.video.currentTime = 2;
      right.video.dispatchEvent(new Event('seeked'));

      const frame = right.viewport.getFrameNumber();

      right.viewport.setViewFraming(left.viewport.getViewFraming());

      expect(right.viewport.getFrameNumber()).toBe(frame);
      expect(right.video.currentTime).toBe(2);
      expect(right.viewport.getViewFraming().zoom).toBeCloseTo(2, 6);
    } finally {
      [left, right].forEach(({ viewport, element }) => {
        viewport.destroy();
        element.remove();
      });
    }
  });
});

describe('suppressEvents on the direct next video viewport', () => {
  /** Counts the camera events and the renders of a viewport. */
  function countEvents(element) {
    const counts = { modified: 0, reset: 0, rendered: 0 };

    element.addEventListener(Enums.Events.CAMERA_MODIFIED, () => {
      counts.modified++;
    });
    element.addEventListener(Enums.Events.CAMERA_RESET, () => {
      counts.reset++;
    });
    element.addEventListener(Enums.Events.IMAGE_RENDERED, () => {
      counts.rendered++;
    });

    return counts;
  }

  it('fires no camera event with suppressEvents in the options, as the legacy viewport fires none, and still renders', async () => {
    const { viewport, element } = await createViewport(undefined, {
      suppressEvents: true,
    });
    const counts = countEvents(element);

    viewport.setPan([12, 5]);
    viewport.setZoom(2);
    viewport.resetViewState();
    viewport.render();
    await nextAnimationFrame();

    expect(viewport.defaultOptions.suppressEvents).toBe(true);
    expect('suppressEvents' in viewport).toBe(false);
    expect(counts.modified).toBe(0);
    expect(counts.reset).toBe(0);
    expect(counts.rendered).toBeGreaterThan(0);

    viewport.destroy();
    element.remove();
  });

  it('still fires the camera events without suppressEvents', async () => {
    const { viewport, element } = await createViewport();
    const counts = countEvents(element);

    viewport.setPan([12, 5]);
    viewport.resetViewState();

    expect(viewport.defaultOptions.suppressEvents).toBeUndefined();
    expect('suppressEvents' in viewport).toBe(false);
    expect(counts.modified).toBeGreaterThan(0);
    expect(counts.reset).toBe(1);

    viewport.destroy();
    element.remove();
  });
});

/**
 * What `getCamera` of the legacy video viewport gave at the fit, measured on
 * the test video of the karma tests: the focal point at the world point of
 * the centre of the canvas, this position, view up and normal, and a parallel
 * scale of half the canvas height in world units.
 */
const LEGACY_CAMERA_AT_FIT = {
  position: [0, 0, 0],
  viewUp: [0, -1, 0],
  viewPlaneNormal: [0, 0, 1],
};

/**
 * What `getImageDataMetadata` of the legacy video viewport gave for a video
 * whose image plane module has 10 rows, 20 columns, a column pixel spacing of
 * 0.5 and a row pixel spacing of 1. It read the metadata with `getVideoImageDataMetadata`.
 */
const LEGACY_PIXEL_SPACED_METADATA = {
  dimensions: [20, 10, 1],
  spacing: [0.5, 1, 1],
  hasPixelSpacing: true,
};

/**
 * What `getSliceIndexForImage` of the legacy video viewport gave for the
 * image id of the frames 7 to 9 and for the image id of the frame 4.
 */
const LEGACY_FRAME_STARTS = [7, 4];

describe('Camera and zoom of the next video viewport', () => {
  let viewport;
  let element;

  beforeEach(async () => {
    ({ viewport, element } = await createViewport());
  });

  afterEach(() => {
    viewport.destroy();
    element.remove();
  });

  it('gives the camera of the frame on display from the resolved view, as getCamera of the legacy video viewport', () => {
    const camera = viewport.getResolvedView().toICamera();
    const worldToCanvasRatio = Math.min(
      WIDTH / VIDEO_WIDTH,
      HEIGHT / VIDEO_HEIGHT
    );

    expect(camera.focalPoint).toEqual(
      viewport.canvasToWorld([WIDTH / 2, HEIGHT / 2])
    );
    expect(camera.focalPoint).toEqual([VIDEO_WIDTH / 2, VIDEO_HEIGHT / 2, 0]);
    expect(camera.position).toEqual(LEGACY_CAMERA_AT_FIT.position);
    expect(camera.viewUp).toEqual(LEGACY_CAMERA_AT_FIT.viewUp);
    expect(camera.viewPlaneNormal).toEqual(
      LEGACY_CAMERA_AT_FIT.viewPlaneNormal
    );
    expect(camera.parallelScale).toBeCloseTo(HEIGHT / 2 / worldToCanvasRatio);
  });

  it('zooms about the centre, or about the canvas point of the second argument of setZoom', () => {
    viewport.setZoom(2);

    expect(viewport.getZoom()).toBeCloseTo(2);
    expect(viewport.getResolvedView().toICamera().focalPoint[0]).toBeCloseTo(
      VIDEO_WIDTH / 2
    );

    const anchor = viewport.canvasToWorld([10, 20]);

    viewport.setZoom(4, [10, 20]);

    expect(viewport.getZoom()).toBeCloseTo(4);
    expect(viewport.canvasToWorld([10, 20])[0]).toBeCloseTo(anchor[0]);
    expect(viewport.canvasToWorld([10, 20])[1]).toBeCloseTo(anchor[1]);
  });
});

describe('Image plane metadata and frames of a video image', () => {
  it('finds the first frame of an image id with FrameRange, as getSliceIndexForImage of the legacy video viewport', () => {
    const uri = 'https://server/studies/1/series/2/instances/3';

    expect([
      utilities.FrameRange.imageIdToFrameStart(`wadors:${uri}/frames/7-9`),
      utilities.FrameRange.imageIdToFrameStart(`wadors:${uri}/frames/4`),
    ]).toEqual(LEGACY_FRAME_STARTS);
  });

  it('reads the image plane metadata of a video image with VideoUtilities, as getImageDataMetadata of the legacy video viewport', () => {
    const provider = (type, imageId) =>
      type === 'imagePlaneModule' && imageId === VIDEO_ID
        ? {
            rows: 10,
            columns: 20,
            columnPixelSpacing: 0.5,
            rowPixelSpacing: 1,
          }
        : undefined;

    metaData.addProvider(provider, 100000);

    try {
      const imageMetadata =
        utilities.VideoUtilities.getVideoImageDataMetadata(VIDEO_ID);

      expect(imageMetadata.dimensions).toEqual(
        LEGACY_PIXEL_SPACED_METADATA.dimensions
      );
      expect(imageMetadata.spacing).toEqual(
        LEGACY_PIXEL_SPACED_METADATA.spacing
      );
      expect(imageMetadata.hasPixelSpacing).toBe(
        LEGACY_PIXEL_SPACED_METADATA.hasPixelSpacing
      );
    } finally {
      metaData.removeProvider(provider);
    }
  });
});

/**
 * Gives a jsdom video element what Safari on iOS gives a video that has not
 * played: its metadata and no frame, and a network that stopped
 * (`suspend`). Only a muted `play()` loads the frame, as Safari allows
 * without a tap; an unmuted one is refused. A seek ends with `seeked`.
 */
function stubSafariVideoElement(video) {
  let paused = true;
  let readyState = 1;

  Object.defineProperty(video, 'videoWidth', { value: VIDEO_WIDTH });
  Object.defineProperty(video, 'videoHeight', { value: VIDEO_HEIGHT });
  Object.defineProperty(video, 'duration', { value: FRAMES / FPS });
  Object.defineProperty(video, 'readyState', { get: () => readyState });
  Object.defineProperty(video, 'networkState', { get: () => 1 });
  let currentTime = 0;

  Object.defineProperty(video, 'currentTime', {
    get: () => currentTime,
    set: (value) => {
      currentTime = value;
      setTimeout(() => video.dispatchEvent(new Event('seeked')), 0);
    },
  });
  Object.defineProperty(video, 'paused', { get: () => paused });
  video.play = jest.fn(() => {
    if (!video.muted) {
      return Promise.reject(new DOMException('no tap', 'NotAllowedError'));
    }
    paused = false;
    readyState = 4;
    video.dispatchEvent(new Event('loadeddata'));

    return Promise.resolve();
  });
  video.pause = jest.fn(() => {
    paused = true;
  });
}

describe('Next video viewport in Safari on iOS', () => {
  it('opens on its first frame although Safari loads only the metadata of a video that has not played', async () => {
    const element = document.createElement('div');

    Object.defineProperty(element, 'clientWidth', { value: WIDTH });
    Object.defineProperty(element, 'clientHeight', { value: HEIGHT });
    document.body.appendChild(element);

    const viewport = new VideoViewport({
      id: 'video-safari',
      element,
      renderingEngineId: 'renderingEngine',
      dataProvider: {
        load: async (id) => ({
          id,
          type: 'video',
          renderedUrl: 'https://server/video.mp4',
          fps: FPS,
          numberOfFrames: FRAMES,
          frameRange: [1, FRAMES],
          modality: 'XC',
          metadata,
        }),
      },
    });

    try {
      const mounted = viewport.setDisplaySets({ displaySetId: VIDEO_ID });

      await flush();

      const video = element.querySelector('video');

      video.muted = false;
      stubSafariVideoElement(video);
      video.dispatchEvent(new Event('loadedmetadata'));

      const outcome = await Promise.race([
        mounted.then(() => 'mounted'),
        new Promise((resolve) => setTimeout(() => resolve('stuck'), 3000)),
      ]);

      expect(outcome).toBe('mounted');
      expect(video.play).toHaveBeenCalled();
      expect(video.paused).toBe(true);
      expect(viewport.getFrameNumber()).toBe(1);
    } finally {
      viewport.destroy();
      element.remove();
    }
  });
});

/**
 * Gives a jsdom video element what Chrome gives a video that it stopped
 * loading after its metadata (`suspend`): the muted `play()` that loads the
 * frame can show a later frame before the pause while `currentTime` and
 * `played` have not moved. A seek to another time shows the frame of that
 * time; a seek to the time that the element has already ends with `seeked`
 * and shows nothing new, as Chrome skips it. `shown.time` is the time of the
 * frame on display.
 */
function stubChromeVideoElement(video, shown) {
  let paused = true;
  let readyState = 1;
  let currentTime = 0;

  Object.defineProperty(video, 'videoWidth', { value: VIDEO_WIDTH });
  Object.defineProperty(video, 'videoHeight', { value: VIDEO_HEIGHT });
  Object.defineProperty(video, 'duration', { value: FRAMES / FPS });
  Object.defineProperty(video, 'readyState', { get: () => readyState });
  Object.defineProperty(video, 'networkState', { get: () => 1 });
  Object.defineProperty(video, 'paused', { get: () => paused });
  Object.defineProperty(video, 'currentTime', {
    get: () => currentTime,
    set: (value) => {
      if (value !== currentTime) {
        currentTime = value;
        shown.time = value;
      }
      setTimeout(() => video.dispatchEvent(new Event('seeked')), 0);
    },
  });
  video.play = jest.fn(() => {
    paused = false;
    readyState = 4;
    shown.time = 1 / FPS;
    video.dispatchEvent(new Event('loadeddata'));

    return Promise.resolve();
  });
  video.pause = jest.fn(() => {
    paused = true;
  });
}

/**
 * Gives a jsdom video element what Chrome gives a video right after its
 * metadata: the network stopped for a moment (`suspend`, idle), then it
 * loads again and the frame comes 40 ms later without a play.
 */
function stubResumingVideoElement(video) {
  let paused = true;
  let readyState = 1;
  let networkState = 1;

  Object.defineProperty(video, 'videoWidth', { value: VIDEO_WIDTH });
  Object.defineProperty(video, 'videoHeight', { value: VIDEO_HEIGHT });
  Object.defineProperty(video, 'duration', { value: FRAMES / FPS });
  Object.defineProperty(video, 'readyState', { get: () => readyState });
  Object.defineProperty(video, 'networkState', { get: () => networkState });
  Object.defineProperty(video, 'paused', { get: () => paused });
  Object.defineProperty(video, 'currentTime', { value: 0, writable: true });
  video.play = jest.fn(() => {
    paused = false;

    return Promise.resolve();
  });
  video.pause = jest.fn(() => {
    paused = true;
  });
  setTimeout(() => {
    networkState = 2;
  }, 5);
  setTimeout(() => {
    readyState = 4;
    video.dispatchEvent(new Event('loadeddata'));
  }, 40);
}

describe('Next video viewport whose network stops for a moment after the metadata', () => {
  it('waits for the frame and does not play the video to get it', async () => {
    const element = document.createElement('div');

    Object.defineProperty(element, 'clientWidth', { value: WIDTH });
    Object.defineProperty(element, 'clientHeight', { value: HEIGHT });
    document.body.appendChild(element);

    const viewport = new VideoViewport({
      id: 'video-resuming',
      element,
      renderingEngineId: 'renderingEngine',
      dataProvider: {
        load: async (id) => ({
          id,
          type: 'video',
          renderedUrl: 'https://server/video.mp4',
          fps: FPS,
          numberOfFrames: FRAMES,
          frameRange: [1, FRAMES],
          modality: 'XC',
          metadata,
        }),
      },
    });

    try {
      const mounted = viewport.setDisplaySets({ displaySetId: VIDEO_ID });

      await flush();

      const video = element.querySelector('video');

      stubResumingVideoElement(video);
      video.dispatchEvent(new Event('loadedmetadata'));

      const outcome = await Promise.race([
        mounted.then(() => 'mounted'),
        new Promise((resolve) => setTimeout(() => resolve('stuck'), 3000)),
      ]);

      expect(outcome).toBe('mounted');
      expect(video.play).not.toHaveBeenCalled();
      expect(viewport.getFrameNumber()).toBe(1);
    } finally {
      viewport.destroy();
      element.remove();
    }
  });
});

describe('Next video viewport after a play that loads the first frame', () => {
  it('shows the first frame when the mount ends, also when the play showed a later frame and the time did not move', async () => {
    const element = document.createElement('div');

    Object.defineProperty(element, 'clientWidth', { value: WIDTH });
    Object.defineProperty(element, 'clientHeight', { value: HEIGHT });
    document.body.appendChild(element);

    const viewport = new VideoViewport({
      id: 'video-played',
      element,
      renderingEngineId: 'renderingEngine',
      dataProvider: {
        load: async (id) => ({
          id,
          type: 'video',
          renderedUrl: 'https://server/video.mp4',
          fps: FPS,
          numberOfFrames: FRAMES,
          frameRange: [1, FRAMES],
          modality: 'XC',
          metadata,
        }),
      },
    });
    const shown = { time: 0 };

    try {
      const mounted = viewport.setDisplaySets({ displaySetId: VIDEO_ID });

      await flush();

      const video = element.querySelector('video');

      stubChromeVideoElement(video, shown);
      video.dispatchEvent(new Event('loadedmetadata'));

      const outcome = await Promise.race([
        mounted.then(() => 'mounted'),
        new Promise((resolve) => setTimeout(() => resolve('stuck'), 3000)),
      ]);

      expect(outcome).toBe('mounted');
      expect(video.play).toHaveBeenCalled();
      expect(video.paused).toBe(true);
      expect(shown.time).toBe(0);
      expect(video.currentTime).toBe(0);
      expect(viewport.getFrameNumber()).toBe(1);
    } finally {
      viewport.destroy();
      element.remove();
    }
  });
});

describe('The appearance of the next video viewport', () => {
  it('keeps the defaults of the mount out of the overrides, so that setting the overrides again changes nothing, and fires once at the mount and once for an edit', async () => {
    const details = [];
    const listener = (evt) => details.push(evt.detail);

    document.addEventListener(
      Enums.Events.DISPLAY_SET_APPEARANCE_CHANGED,
      listener,
      true
    );

    const { viewport, element } = await createViewport();

    try {
      expect(viewport.getDisplaySetAppearance(VIDEO_ID)).toEqual({});
      expect(viewport.getEffectiveDisplaySetAppearance(VIDEO_ID)).toEqual({
        visible: true,
        opacity: 1,
        playbackRate: 1,
        loop: true,
        muted: true,
        objectFit: 'contain',
      });

      viewport.setPlaybackRate(2);
      viewport.setDisplaySetAppearance(
        VIDEO_ID,
        viewport.getDisplaySetAppearance(VIDEO_ID)
      );

      expect(viewport.getDisplaySetAppearance(VIDEO_ID)).toEqual({
        playbackRate: 2,
      });
      expect(
        details.map(({ displaySetId, cause, changedKeys }) => ({
          displaySetId,
          cause,
          changedKeys,
        }))
      ).toEqual([
        {
          displaySetId: VIDEO_ID,
          cause: 'mount',
          changedKeys: [
            'visible',
            'opacity',
            'playbackRate',
            'loop',
            'muted',
            'objectFit',
          ],
        },
        {
          displaySetId: VIDEO_ID,
          cause: 'edit',
          changedKeys: ['playbackRate'],
        },
      ]);
    } finally {
      document.removeEventListener(
        Enums.Events.DISPLAY_SET_APPEARANCE_CHANGED,
        listener,
        true
      );
      viewport.destroy();
      element.remove();
    }
  });
});
