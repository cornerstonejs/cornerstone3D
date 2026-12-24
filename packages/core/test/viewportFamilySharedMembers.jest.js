import {
  describe,
  it,
  expect,
  afterEach,
  beforeEach,
  jest,
} from '@jest/globals';
import vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import { Enums, metaData, viewportHasPan, viewportHasZoom } from '../src/index';
import renderingEngineCache from '../src/RenderingEngine/renderingEngineCache';
import ECGViewport from '../src/RenderingEngine/Viewports/ECG/ECGViewport';
import VideoViewport from '../src/RenderingEngine/Viewports/Video/VideoViewport';
import VolumeViewport3D from '../src/RenderingEngine/Viewports/Volume3D/VolumeViewport3D';
import WSIViewport from '../src/RenderingEngine/Viewports/WSI/WSIViewport';
import {
  cleanUp,
  createCpuViewport,
  createLocalVolume,
  destroyViewport,
} from './utils/cpuPlanarViewport';
import {
  IMAGE_ID as SLIDE_ID,
  createClient,
  withMicroscopyViewer,
} from './utils/wsiStandIn';
import { displaySetRegistry } from '@cornerstonejs/metadata';

/**
 * The members that every viewport type has (GENVIEW-FAMILY-6 of the code
 * design of the generic viewport), with one meaning: the zoom and the pan are
 * in the same units, the pan and the rotation are those of the framing, and a
 * write renders and fires one CAMERA_MODIFIED.
 */

const { Events, MetadataModules, OrientationAxis } = Enums;
const SHARED_MEMBERS = [
  'getZoom',
  'setZoom',
  'getPan',
  'setPan',
  'getRotation',
  'getViewState',
  'resetViewState',
];
const LEGACY_MEMBERS = ['getCamera', 'setCamera'];
const WIDTH = 400;
const HEIGHT = 300;
const VIDEO_ID = 'wadors:https://server/studies/1/series/2/instances/3';
const ECG_ID = 'ecg:sharedMembers';
const VOLUME_ID = 'sharedMembersVolume';
/** The sample 1000 of the first lead: the world of an ECG ends at its record. */
const ECG_WORLD = [1000, 0, 0];

/** Makes an element of the test size in the document. */
function createElement() {
  const element = document.createElement('div');

  Object.defineProperty(element, 'clientWidth', { value: WIDTH });
  Object.defineProperty(element, 'clientHeight', { value: HEIGHT });
  document.body.appendChild(element);

  return element;
}

/** Makes a canvas of the test size. */
function createCanvas() {
  const canvas = document.createElement('canvas');

  Object.defineProperty(canvas, 'clientWidth', { value: WIDTH });
  Object.defineProperty(canvas, 'clientHeight', { value: HEIGHT });
  canvas.width = WIDTH;
  canvas.height = HEIGHT;

  return canvas;
}

function createPlanar() {
  const viewport = createCpuViewport('planar', {
    orientation: OrientationAxis.AXIAL,
  });

  return {
    viewport,
    mount: async () => {
      createLocalVolume(VOLUME_ID, { dimensions: [32, 24, 6] });
      await viewport.setDisplaySets({ displaySetId: VOLUME_ID });
    },
    destroy: () => destroyViewport(viewport),
  };
}

function createVolume3D() {
  const renderer = {
    ...vtkRenderer.newInstance(),
    computeVisiblePropBounds: () => [0, 40, 0, 30, 0, 12],
  };
  const engine = {
    id: 'sharedMembers3D',
    getRenderer: () => renderer,
    renderViewport() {},
  };

  renderingEngineCache.set(engine);

  const viewport = new VolumeViewport3D({
    id: 'volume3D',
    element: createElement(),
    renderingEngineId: engine.id,
    canvas: createCanvas(),
    sWidth: WIDTH,
    sHeight: HEIGHT,
    defaultOptions: { orientation: OrientationAxis.CORONAL },
    dataProvider: { load: async (id) => ({ id }) },
    renderPathResolver: {
      resolve: () => ({
        createRenderPath: () => ({
          addData: async () => ({
            rendering: { renderMode: 'vtkGeometry3d' },
            updateAppearance() {},
            applyViewState() {},
            getFrameOfReferenceUID: () => 'for-3d',
            removeData() {},
          }),
        }),
      }),
    },
  });

  return {
    viewport,
    mount: async () => {
      await viewport.setDisplaySets({ displaySetId: 'surface' });
      viewport.resetViewState();
    },
    destroy: () => {
      viewport.destroy();
      renderingEngineCache.delete(engine.id);
    },
  };
}

/** Gives a jsdom video element what a loaded video has. */
function stubVideoElement(video) {
  Object.defineProperty(video, 'videoWidth', { value: 200 });
  Object.defineProperty(video, 'videoHeight', { value: 100 });
  Object.defineProperty(video, 'duration', { value: 5 });
  Object.defineProperty(video, 'readyState', { value: 4 });
  Object.defineProperty(video, 'currentTime', { value: 0, writable: true });
  Object.defineProperty(video, 'paused', { get: () => true });
  video.play = jest.fn(() => Promise.resolve());
  video.pause = jest.fn();
}

function createVideo() {
  const viewport = new VideoViewport({
    id: 'video',
    element: createElement(),
    renderingEngineId: 'renderingEngine',
    dataProvider: {
      load: async (id) => ({
        id,
        type: 'video',
        renderedUrl: 'https://server/video.mp4',
        fps: 10,
        numberOfFrames: 50,
        frameRange: [1, 50],
        modality: 'XC',
        metadata: {
          bitsAllocated: 8,
          numberOfComponents: 3,
          origin: [0, 0, 0],
          rows: 100,
          columns: 200,
          direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          dimensions: [200, 100, 1],
          spacing: [1, 1, 1],
          hasPixelSpacing: false,
          numVoxels: 20000,
          imagePlaneModule: {},
        },
      }),
    },
  });

  return {
    viewport,
    mount: async () => {
      const mounted = viewport.setDisplaySets({ displaySetId: VIDEO_ID });

      await new Promise((resolve) => setTimeout(resolve, 0));

      const video = viewport.element.querySelector('video');

      stubVideoElement(video);
      video.dispatchEvent(new Event('loadedmetadata'));
      await mounted;
    },
    destroy: () => viewport.destroy(),
  };
}

/** The ECG module of a record of two leads. */
function ecgModuleProvider(type, imageId) {
  if (type !== MetadataModules.ECG || imageId !== ECG_ID) {
    return;
  }

  const samples = Int16Array.from({ length: 5000 }, (_, index) =>
    Math.round(800 * Math.sin(index / 20))
  );

  return {
    numberOfWaveformChannels: 2,
    numberOfWaveformSamples: samples.length,
    samplingFrequency: 500,
    channelDefinitionSequence: ['I', 'II'].map((codeMeaning) => ({
      channelSourceSequence: { codeMeaning },
      mvPerUnit: 0.001,
    })),
    waveformData: { retrieveBulkData: async () => [samples, samples] },
  };
}

function createECG() {
  const viewport = new ECGViewport({
    id: 'ecg',
    element: createElement(),
    canvas: createCanvas(),
    renderingEngineId: 'renderingEngine',
  });

  return {
    viewport,
    mount: async () => {
      metaData.addProvider(ecgModuleProvider, 100000);
      await viewport.setDisplaySets({ displaySetId: ECG_ID });
    },
    destroy: () => {
      viewport.destroy();
      metaData.removeProvider(ecgModuleProvider);
    },
  };
}

function createWholeSlide() {
  const viewport = new WSIViewport({
    id: 'wholeSlide',
    element: createElement(),
    canvas: createCanvas(),
    renderingEngineId: 'renderingEngine',
  });

  return {
    viewport,
    mount: async () => {
      displaySetRegistry.add(SLIDE_ID, {
        imageIds: [SLIDE_ID],
        options: { miniNavigationOverlay: false, webClient: createClient() },
      });
      await withMicroscopyViewer(0.4, () =>
        viewport.setDisplaySets({ displaySetId: SLIDE_ID })
      );
    },
    destroy: () => viewport.destroy(),
  };
}

function expectClose(actual, expected, precision = 3) {
  expect(actual.length).toBe(expected.length);
  actual.forEach((value, index) =>
    expect(value).toBeCloseTo(expected[index], precision)
  );
}

/** Compares two angles in degrees, where 359.9999999 is 0. */
function expectAngle(actual, expected) {
  const difference = (((actual - expected) % 360) + 540) % 360;

  expect(difference - 180).toBeCloseTo(0, 4);
}

/** The pan of the framing in canvas pixels on the screen. */
function framingPan(viewport) {
  const { pan, zoom = 1 } = viewport.getViewFraming();

  return [pan[0] * zoom, pan[1] * zoom];
}

/** Records the cause of each CAMERA_MODIFIED of a viewport. */
function recordCameraModified(viewport) {
  const causes = [];

  viewport.element.addEventListener(Events.CAMERA_MODIFIED, ({ detail }) =>
    causes.push(detail.cause)
  );

  return causes;
}

/** Each viewport type: how to make it, and whether its view can turn. */
const FAMILIES = [
  ['planar', createPlanar, true],
  ['3D', createVolume3D, true],
  ['video', createVideo, true],
  ['ECG', createECG, false],
  ['whole slide', createWholeSlide, true],
];

describe.each(FAMILIES)(
  'The shared members of a %s viewport',
  (_, create, turns) => {
    let made;
    let viewport;

    beforeEach(() => {
      made = create();
      viewport = made.viewport;
    });

    afterEach(() => {
      made.destroy();
      cleanUp();
      document.body.innerHTML = '';
    });

    it('are all there, without the legacy camera', () => {
      SHARED_MEMBERS.forEach((member) =>
        expect([member, typeof viewport[member]]).toEqual([member, 'function'])
      );
      LEGACY_MEMBERS.forEach((member) =>
        expect([member, viewport[member]]).toEqual([member, undefined])
      );
      expect(viewportHasPan(viewport)).toBe(true);
      expect(viewportHasZoom(viewport)).toBe(true);
    });

    it('answer before anything is mounted', () => {
      expect(viewport.getZoom()).toBe(1);
      expect(viewport.getPan()).toEqual([0, 0]);
      expect(viewport.getRotation()).toBe(0);
      expect(viewport.getViewState()).toBeDefined();
    });

    it('give and take the pan of the framing in canvas pixels, at a zoom and a rotation', async () => {
      await made.mount();
      viewport.setViewFraming({ zoom: 2, ...(turns && { rotation: 30 }) });
      viewport.setPan([40, -20]);

      expectClose(viewport.getPan(), [40, -20]);
      expectClose(framingPan(viewport), [40, -20]);
      expect(viewport.getViewFraming().zoom).toBeCloseTo(2, 6);

      const world =
        viewport.type === 'ecg' ? ECG_WORLD : viewport.canvasToWorld([20, 30]);
      const point = viewport.worldToCanvas(world);
      const [x, y] = viewport.getPan();

      viewport.setPan([x + 7, y + 4]);

      // The world points of a slide have single precision.
      expectClose(
        viewport.worldToCanvas(world),
        [point[0] + 7, point[1] + 4],
        2
      );
    });

    it('change nothing with setPan(getPan())', async () => {
      await made.mount();
      viewport.setViewFraming({
        zoom: 1.5,
        pan: [12, 9],
        ...(turns && { rotation: 40 }),
      });

      const before = viewport.getViewFraming();

      viewport.setPan(viewport.getPan());

      const after = viewport.getViewFraming();

      expect(after.zoom).toBeCloseTo(before.zoom, 6);
      expectClose(after.pan, before.pan);
      expect(viewport.getRotation()).toBeCloseTo(turns ? 40 : 0, 4);
    });

    it.each([
      ['as it is', (viewState) => ({ ...viewState })],
      ['through JSON', (viewState) => JSON.parse(JSON.stringify(viewState))],
    ])(
      'take a stored view state back %s, of the mount and of another view',
      async (_copy, copy) => {
        await made.mount();

        const expectBack = (move) => {
          const stored = copy(viewport.getViewState());
          const { zoom, pan } = viewport.getViewFraming();

          move();
          viewport.setViewState(stored);
          expect(viewport.getViewFraming().zoom).toBeCloseTo(zoom, 6);
          expectClose(viewport.getViewFraming().pan, pan);
        };

        expectBack(() => viewport.setPan([30, 20]));
        viewport.setViewFraming({ zoom: 3 }, { anchorCanvas: [20, 30] });
        expectBack(() => viewport.setViewFraming({ zoom: 1.2, pan: [5, 5] }));
      }
    );

    it('render and fire one CAMERA_MODIFIED of cause view for a pan', async () => {
      await made.mount();

      const causes = recordCameraModified(viewport);
      const render = jest.spyOn(viewport, 'render');

      viewport.setPan([5, 6]);

      expect(causes).toEqual(['view']);
      expect(render).toHaveBeenCalledTimes(1);
    });

    it('give the rotation of the framing in degrees', async () => {
      await made.mount();

      expect(viewport.getRotation()).toBeCloseTo(0, 6);

      if (!turns) {
        return;
      }

      [90, 30, 0].forEach((rotation) => {
        viewport.setViewFraming({ rotation });

        expectAngle(viewport.getRotation(), rotation);
        expect(viewport.getRotation()).toBe(viewport.getViewFraming().rotation);
      });
    });
  }
);
