/**
 * Synthetic series of images on real planar viewports for jest tests. The id of
 * an image names its place: `wadors:order:6` and `wadors:order:scan2:6` are
 * slice 6, at z = 18 mm. The images of `phase<p>` are a series of their own for
 * each p, with p as `TemporalPositionIdentifier` and in their pixels.
 */
import {
  cache,
  displaySetRegistry,
  imageLoader,
  metaData,
  setRenderBackend,
  utilities,
} from '../../src';
import { createPlanarViewportOnStandInEngine } from './planarViewportOnStandInEngine';

const SIZE = 16;
const FRAME = 'image-order-frame';

/** The slice (z = 3 mm times its number) that an image id names. */
export const sliceOf = (imageId) => Number(imageId.split(':').pop());

const phaseOf = (imageId) => Number(/:phase(\d+):/.exec(imageId)?.[1] ?? 0);

function loadSlice(imageId) {
  const pixels = new Int16Array(SIZE * SIZE).fill(
    100 * phaseOf(imageId) + sliceOf(imageId)
  );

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
    generalSeriesModule: {
      modality: 'CT',
      seriesInstanceUID: `order${phaseOf(imageId)}`,
    },
    instance: phaseOf(imageId)
      ? { TemporalPositionIdentifier: phaseOf(imageId) }
      : undefined,
  }[type];
}

export async function waitFor(condition) {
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

let engine;

/** Registers the loader of a scheme and the metadata of its images. */
export function setUpSeries(scheme) {
  setRenderBackend('cpu');
  imageLoader.registerImageLoader(scheme, loadSlice);
  metaData.addProvider(provider, 20000);
}

/** Removes the viewport, the images and what `setUpSeries` registered. */
export function tearDownSeries() {
  engine?.destroy();
  engine = undefined;
  setRenderBackend('auto');
  cache.purgeCache();
  displaySetRegistry.clear();
  metaData.removeProvider(provider);
  imageLoader.unregisterAllImageLoaders();
}

/** Mounts a display set of the images on a planar viewport of its own. */
export async function mountSeries(imageIds, options, descriptor = {}) {
  const element = document.createElement('div');
  let viewport;

  document.body.appendChild(element);
  setSize(element, 64, 64);
  ({ renderingEngine: engine, viewport } = createPlanarViewportOnStandInEngine(
    element,
    'order'
  ));
  displaySetRegistry.add('order', { imageIds, ...descriptor });
  await viewport.setDisplaySets({ displaySetId: 'order', options });

  return viewport;
}
