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
  volumeLoader,
} from '@cornerstonejs/core';
import StreamingDynamicImageVolume from '@cornerstonejs/core/cache/classes/StreamingDynamicImageVolume';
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
 * @param options.size - the columns and the rows of an image, if it is square
 * @param options.typeOf - the array type that image k is stored in
 * @param options.spacing - the size of a pixel along a row and along a column
 * @param options.value - the value of pixel i, j of image k, or its values
 * @param options.components - the values of a pixel, 3 for images in colour
 * @param options.plane - more of the image plane module, or a function of k
 * @param options.suvbw - the factor to SUV of a PET image, or a function of k
 * @param options.loaded - the images that are in the cache, all by default
 * @param options.displaySet - whether a display set has the series
 */
export async function createSeries(
  name,
  positions,
  {
    modality = 'CT',
    size = 16,
    columns = size,
    rows = size,
    typeOf = () => Float32Array,
    spacing = [1, 1],
    row = [1, 0, 0],
    column = [0, 1, 0],
    corner = [0, 0, 0],
    plane = {},
    phases,
    value = (k) => 10 * (k + 1),
    components = 1,
    suvbw = 1,
    loaded = positions.map((_, k) => k),
    displaySet = true,
  } = {}
) {
  const normal = cross(row, column);
  const imageIds = positions.map((_, k) => `stats:${name}:${k}`);
  imageIds.forEach((imageId, k) => {
    planes.set(imageId, {
      columns,
      rows,
      PixelArray: typeOf(k),
      components,
      modality,
      value: (i, j) => value(k, i, j),
      imagePlaneModule: {
        frameOfReferenceUID: 'frame',
        rows,
        columns,
        imageOrientationPatient: [...row, ...column],
        rowCosines: row,
        columnCosines: column,
        imagePositionPatient: corner.map(
          (x, a) => x + normal[a] * positions[k]
        ),
        pixelSpacing: [spacing[1], spacing[0]],
        rowPixelSpacing: spacing[1],
        columnPixelSpacing: spacing[0],
        ...(typeof plane === 'function' ? plane(k) : plane),
      },
      imagePixelModule: {
        ...(components === 1
          ? {
              bitsAllocated: 16,
              bitsStored: 16,
              highBit: 15,
              pixelRepresentation: 1,
              photometricInterpretation: 'MONOCHROME2',
            }
          : {
              bitsAllocated: 8,
              bitsStored: 8,
              highBit: 7,
              pixelRepresentation: 0,
              photometricInterpretation: 'RGB',
            }),
        samplesPerPixel: components,
      },
      generalSeriesModule: { modality, seriesInstanceUID: name },
      scalingModule:
        modality === 'PT'
          ? { suvbw: typeof suvbw === 'function' ? suvbw(k) : suvbw }
          : undefined,
      petSeriesModule: modality === 'PT' ? { units: 'BQML' } : undefined,
      TemporalPositionIdentifier: phases?.[k],
    });
  });
  if (displaySet) displaySetRegistry.add(name, { imageIds });
  for (const k of loaded) await imageLoader.loadAndCacheImage(imageIds[k]);
  return imageIds;
}

/**
 * A cached 4D PET. Its value is 100 times the phase.
 *
 * @param holes - the slices that a phase does not have, by phase number
 * @returns the volume, and the image of each slice of each phase
 */
export async function createDynamicPet(
  positions,
  holes = {},
  { phases = [1, 2], ...options } = {}
) {
  const frames = phases.flatMap((phase) =>
    positions
      .map((position, k) => ({ phase, position, k }))
      .filter(({ k }) => !holes[phase]?.includes(k))
  );
  const imageIds = await createSeries(
    'pet',
    frames.map(({ position }) => position),
    {
      modality: 'PT',
      phases: frames.map(({ phase }) => phase),
      value: (n) => 100 * frames[n].phase,
      ...options,
    }
  );
  const groups = phases.map((phase) => {
    const group = new Array(positions.length);
    frames.forEach((frame, n) => {
      if (frame.phase === phase) group[frame.k] = imageIds[n];
    });
    return group;
  });
  const dimensions = [16, 16, positions.length];
  const data = {
    dimensions,
    imageIdGroups: groups,
    numberOfComponents: 1,
    dataType: 'Float32Array',
  };
  const volume = new StreamingDynamicImageVolume(
    {
      ...data,
      volumeId: 'pet-volume',
      metadata: { FrameOfReferenceUID: 'frame', Modality: 'PT' },
      spacing: [1, 1, positions[1] - positions[0]],
      origin: [0, 0, positions[0]],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      imageIds,
      splittingTag: 'TemporalPositionIdentifier',
      voxelManager:
        utilities.VoxelManager.createScalarDynamicVolumeVoxelManager({
          ...data,
          dimensionGroupNumber: 1,
        }),
    },
    { imageIds, loadStatus: { loaded: true, callbacks: [] } }
  );
  cache.putVolumeSync('pet-volume', volume);
  return { volume, groups };
}

/** Takes an image out of the cache. The next load brings it back. */
export function evictImage(imageId) {
  cache.removeImageLoadObject(imageId, { force: true });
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
  if (broken.has(imageId))
    return { promise: Promise.reject(new Error(`no file for ${imageId}`)) };
  const entry = planes.get(imageId);
  if (entry.hidden) planes.set(imageId, entry.hidden);
  const {
    columns,
    rows,
    PixelArray,
    components,
    value,
    modality,
    imagePlaneModule,
  } = planes.get(imageId);
  const pixels = new PixelArray(columns * rows * components);
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < columns; i++)
      pixels.set([value(i, j)].flat(), (j * columns + i) * components);
  const image = {
    imageId,
    rows,
    columns,
    height: rows,
    width: columns,
    slope: 1,
    intercept: 0,
    dataType: PixelArray.name,
    numberOfComponents: components,
    sizeInBytes: pixels.byteLength,
    rowPixelSpacing: imagePlaneModule.rowPixelSpacing,
    columnPixelSpacing: imagePlaneModule.columnPixelSpacing,
    getPixelData: () => pixels,
    voxelManager: utilities.VoxelManager.createImageVoxelManager({
      width: columns,
      height: rows,
      scalarData: pixels,
      numberOfComponents: components,
    }),
    ...(modality === 'PT' && {
      preScale: {
        enabled: true,
        scaled: true,
        scalingParameters: planes.get(imageId).scalingModule,
      },
    }),
  };
  return { promise: Promise.resolve(image) };
}

/**
 * Adds a segmentation with one labelmap image for each given source image.
 *
 * @param segmentAt - the segment of pixel i, j of the source image
 * @param options - how to store the labelmap images
 */
export function createMask(
  segmentationId,
  sourceIds,
  segmentAt,
  data = {},
  options = {}
) {
  const images = createMaskImages(sourceIds, segmentAt, options);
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

/** One labelmap image for each given source image, with its voxels. */
export function createMaskImages(sourceIds, segmentAt, options = {}) {
  const images = imageLoader.createAndCacheDerivedLabelmapImages(
    sourceIds,
    options
  );
  images.forEach((image, index) => {
    const { columns, rows, voxelManager } = image;
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < columns; i++) {
        const segment = segmentAt(i, j, sourceIds[index]);
        if (segment) voxelManager.setAtIndex(j * columns + i, segment);
      }
  });
  return images;
}

/** Adds a segmentation with one labelmap volume over a cached volume. */
export function createMaskVolume(
  segmentationId,
  referencedVolumeId,
  segmentAt
) {
  const { dimensions, volumeId, voxelManager } =
    volumeLoader.createAndCacheDerivedLabelmapVolume(referencedVolumeId, {
      volumeId: `${segmentationId}-volume`,
    });
  const { imageIds } = cache.getVolume(referencedVolumeId);
  for (let k = 0; k < dimensions[2]; k++)
    for (let j = 0; j < dimensions[1]; j++)
      for (let i = 0; i < dimensions[0]; i++) {
        const segment = segmentAt(i, j, imageIds[k]);
        if (segment) voxelManager.setAtIJK(i, j, k, segment);
      }
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: {}, 2: {} },
      representation: {
        type: 'Labelmap',
        data: { volumeId, referencedVolumeId },
      },
    },
  ]);
}

/** Numbers from 0 to 1, the same ones for each seed. */
export function randomFrom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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
