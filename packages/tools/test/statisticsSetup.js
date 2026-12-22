// A series of real cached images, its labelmap images, and the real compute
// worker in the test thread. The test file has to mock comlink, whose `expose`
// hands over the worker:
//
// jest.mock('comlink', () => ({
//   ...jest.requireActual('comlink'),
//   expose: (worker) => (globalThis.mockComputeWorker = worker),
// }));
import {
  cache,
  displaySetRegistry,
  getWebWorkerManager,
  imageLoader,
  metaData,
  utilities,
} from '@cornerstonejs/core';
import '../src/workers/computeWorker';
import * as segmentation from '../src/stateManagement/segmentation';
import getStatistics from '../src/utilities/segmentation/getStatistics';

const planes = new Map();
const broken = new Set();

const provider = (type, imageId) => planes.get(imageId)?.[type];

const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/**
 * Registers a series with one image for each position in mm along the normal.
 *
 * @param options.spacing - the size of a pixel along a row and along a column
 * @param options.value - the value of pixel i, j of image k
 * @param options.loaded - the images that are in the cache, all by default
 * @param options.displaySet - whether a display set has the series
 */
export async function createSeries(
  name,
  positions,
  {
    modality = 'CT',
    size = 16,
    spacing = [1, 1],
    row = [1, 0, 0],
    column = [0, 1, 0],
    corner = [0, 0, 0],
    plane = {},
    phases,
    value = (k) => 10 * (k + 1),
    loaded = positions.map((_, k) => k),
    displaySet = true,
  } = {}
) {
  const normal = cross(row, column);
  const imageIds = positions.map((_, k) => `stats:${name}:${k}`);
  imageIds.forEach((imageId, k) => {
    planes.set(imageId, {
      size,
      modality,
      value: (i, j) => value(k, i, j),
      imagePlaneModule: {
        frameOfReferenceUID: 'frame',
        rows: size,
        columns: size,
        imageOrientationPatient: [...row, ...column],
        rowCosines: row,
        columnCosines: column,
        imagePositionPatient: corner.map(
          (x, a) => x + normal[a] * positions[k]
        ),
        pixelSpacing: [spacing[1], spacing[0]],
        rowPixelSpacing: spacing[1],
        columnPixelSpacing: spacing[0],
        ...plane,
      },
      imagePixelModule: {
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        samplesPerPixel: 1,
        pixelRepresentation: 1,
        photometricInterpretation: 'MONOCHROME2',
      },
      generalSeriesModule: { modality, seriesInstanceUID: name },
      scalingModule: modality === 'PT' ? { suvbw: 1 } : undefined,
      TemporalPositionIdentifier: phases?.[k],
    });
  });
  if (displaySet) displaySetRegistry.add(name, { imageIds });
  for (const k of loaded) await imageLoader.loadAndCacheImage(imageIds[k]);
  return imageIds;
}

/** Makes the next loads of an image fail. */
export function breakImage(imageId) {
  broken.add(imageId);
}

/** Removes the metadata of an image until its file is loaded. */
export function hideMetadataUntilLoaded(imageId) {
  const entry = planes.get(imageId);
  planes.set(imageId, { hidden: entry });
}

function loadImage(imageId) {
  const entry = planes.get(imageId);
  if (entry.hidden) planes.set(imageId, entry.hidden);
  const { size, value, modality, imagePlaneModule } = planes.get(imageId);
  const pixels = new Float32Array(size * size);
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) pixels[j * size + i] = value(i, j);
  const image = {
    imageId,
    rows: size,
    columns: size,
    height: size,
    width: size,
    slope: 1,
    intercept: 0,
    dataType: 'Float32Array',
    numberOfComponents: 1,
    sizeInBytes: pixels.byteLength,
    rowPixelSpacing: imagePlaneModule.rowPixelSpacing,
    columnPixelSpacing: imagePlaneModule.columnPixelSpacing,
    getPixelData: () => pixels,
    voxelManager: utilities.VoxelManager.createImageVoxelManager({
      width: size,
      height: size,
      scalarData: pixels,
      numberOfComponents: 1,
    }),
    ...(modality === 'PT' && {
      preScale: {
        enabled: true,
        scaled: true,
        scalingParameters: { suvbw: 1 },
      },
    }),
  };
  return {
    promise: broken.has(imageId)
      ? Promise.reject(new Error(`no file for ${imageId}`))
      : Promise.resolve(image),
  };
}

/**
 * Adds a segmentation with one labelmap image for each given source image.
 *
 * @param segmentAt - the segment of pixel i, j of the source image
 */
export function createMask(segmentationId, sourceIds, segmentAt, data = {}) {
  const images = imageLoader.createAndCacheDerivedLabelmapImages(sourceIds);
  images.forEach((image, index) => {
    const { columns, rows, voxelManager } = image;
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < columns; i++) {
        const segment = segmentAt(i, j, sourceIds[index]);
        if (segment) voxelManager.setAtIndex(j * columns + i, segment);
      }
  });
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: {}, 2: {} },
      representation: {
        type: 'Labelmap',
        data: {
          imageIds: images.map(({ imageId }) => imageId),
          referencedImageIds: sourceIds,
          ...data,
        },
      },
    },
  ]);
  return images;
}

export const measure = (segmentationId, options = {}) =>
  getStatistics({ segmentationId, segmentIndices: 1, ...options });

/** Pixels (4..5, 4..5): 4 voxels of segment 1. */
export const square = (i, j) => (i >= 4 && i < 6 && j >= 4 && j < 6 ? 1 : 0);

let executeTask;
beforeEach(() => {
  metaData.addProvider(provider, 10000);
  imageLoader.registerImageLoader('stats', loadImage);
  jest
    .spyOn(getWebWorkerManager(), 'registerWorker')
    .mockImplementation(() => {});
  executeTask = jest
    .spyOn(getWebWorkerManager(), 'executeTask')
    .mockImplementation(async (_worker, method, args) =>
      globalThis.mockComputeWorker[method](structuredClone(args))
    );
});

afterEach(() => {
  segmentation.removeAllSegmentations();
  displaySetRegistry.clear();
  cache.purgeCache();
  metaData.removeProvider(provider);
  planes.clear();
  broken.clear();
  jest.restoreAllMocks();
});

/** The worker functions that the last test called. */
export const workerTasks = () => executeTask.mock.calls.map(([, name]) => name);
