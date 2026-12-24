import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import {
  cache,
  displaySetRegistry,
  Enums,
  imageLoader,
  init,
  metaData,
  setRenderBackend,
  utilities,
} from '../src';
import { createPlanarViewportOnStandInEngine } from './utils/planarViewportOnStandInEngine';

const { ACQUISITION, SAGITTAL } = Enums.OrientationAxis;
const SLICES = 8;
const SIZE = 16;
const FRAME = 'image-order-frame';

/** The slice (z = 3 mm times its number) that an image id names. */
const sliceOf = (imageId) => Number(imageId.split(':').pop());

function loadSlice(imageId) {
  const pixels = new Int16Array(SIZE * SIZE).fill(100 + 90 * sliceOf(imageId));

  return {
    promise: Promise.resolve({
      imageId,
      rows: SIZE,
      columns: SIZE,
      width: SIZE,
      height: SIZE,
      slope: 1,
      intercept: 0,
      windowCenter: 500,
      windowWidth: 1000,
      minPixelValue: pixels[0],
      maxPixelValue: pixels[0],
      numberOfComponents: 1,
      dataType: 'Int16Array',
      color: false,
      rowPixelSpacing: 1,
      columnPixelSpacing: 1,
      sizeInBytes: pixels.byteLength,
      imageFrame: { photometricInterpretation: 'MONOCHROME2' },
      getPixelData: () => pixels,
      voxelManager: utilities.VoxelManager.createImageVoxelManager({
        width: SIZE,
        height: SIZE,
        numberOfComponents: 1,
        scalarData: pixels,
      }),
    }),
  };
}

function provider(type, imageId) {
  if (!/^wado(uri|rs):order:/.test(imageId)) {
    return;
  }

  return {
    imagePlaneModule: {
      frameOfReferenceUID: FRAME,
      rows: SIZE,
      columns: SIZE,
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      imagePositionPatient: [0, 0, 3 * sliceOf(imageId)],
      pixelSpacing: [1, 1],
      rowPixelSpacing: 1,
      columnPixelSpacing: 1,
    },
    imagePixelModule: {
      photometricInterpretation: 'MONOCHROME2',
      samplesPerPixel: 1,
      bitsAllocated: 16,
      bitsStored: 16,
      highBit: 15,
      pixelRepresentation: 1,
      rows: SIZE,
      columns: SIZE,
    },
    generalSeriesModule: { modality: 'CT', seriesInstanceUID: 'order' },
  }[type];
}

async function waitFor(condition) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (condition()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('waitFor timed out');
}

function setSize(element, width, height) {
  for (const name of [
    'offsetWidth',
    'offsetHeight',
    'clientWidth',
    'clientHeight',
  ]) {
    Object.defineProperty(element, name, {
      value: name.endsWith('Width') ? width : height,
    });
  }
  element.getBoundingClientRect = () => ({ width, height });
}

/**
 * The order of the images that an application gives does not change what the
 * viewport shows: a turn to another plane makes the volume of the images, whose
 * slices are sorted by position, and the way back ends on the image that the
 * pane left.
 */
describe.each(['wadouri', 'wadors'])('A series of %s images', (scheme) => {
  let renderingEngine;

  beforeAll(() => {
    window.devicePixelRatio = 1;
    init({});
  });

  beforeEach(() => {
    setRenderBackend('cpu');
    imageLoader.registerImageLoader(scheme, loadSlice);
    metaData.addProvider(provider, 20000);
  });

  afterEach(() => {
    renderingEngine?.destroy();
    renderingEngine = undefined;
    setRenderBackend('auto');
    cache.purgeCache();
    displaySetRegistry.clear();
    metaData.removeProvider(provider);
    imageLoader.unregisterAllImageLoaders();
  });

  async function mount(imageIds, options) {
    const element = document.createElement('div');
    let viewport;

    document.body.appendChild(element);
    setSize(element, 64, 64);
    ({ renderingEngine, viewport } = createPlanarViewportOnStandInEngine(
      element,
      'order'
    ));
    displaySetRegistry.add('order', { imageIds });
    await viewport.setDisplaySets({ displaySetId: 'order', options });

    return viewport;
  }

  const ascending = Array.from(
    { length: SLICES },
    (_, slice) => `${scheme}:order:${slice}`
  );

  describe.each([
    ['along the scan axis', ascending],
    ['against the scan axis', [...ascending].reverse()],
  ])('listed %s', (_name, order) => {
    it('comes back to the image that it left, turn after turn, and keeps the list', async () => {
      const imageIds = [...order];
      const left = `${scheme}:order:6`;
      const viewport = await mount(imageIds, {
        orientation: ACQUISITION,
        initialImageIdIndex: imageIds.indexOf(left),
      });

      expect(viewport.getCurrentImageId()).toBe(left);

      for (let turn = 0; turn < 2; turn++) {
        viewport.setOrientation(SAGITTAL);
        await waitFor(() => viewport.getCurrentImageId() !== left);
        viewport.setOrientation(ACQUISITION);
        await waitFor(() => viewport.getCurrentImageId());

        expect(viewport.getCurrentImageId()).toBe(left);
      }

      expect(imageIds).toEqual(order);
    });
  });
});
