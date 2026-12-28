import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';

import cache from '../src/cache/cache';
import { ImageQualityStatus } from '../src/enums';
import * as imageLoader from '../src/loaders/imageLoader';
import * as volumeLoader from '../src/loaders/volumeLoader';
import * as metaData from '../src/metaData';
import VoxelManager from '../src/utilities/VoxelManager';

// A tool makes a volume over the images of a stack, of which only some have
// arrived, or only as a reduced stage or the copy of a neighbour. A pane can show
// that volume later, because both take the same default volume id.

const { ADJACENT_REPLICATE, LOSSY, FULL_RESOLUTION } = ImageQualityStatus;
const imageIds = [0, 1, 2, 3].map((k) => `stack:${k}`);
const FULL = [1, 2, 3, 4];
const sliceOf = (imageId) => Number(imageId.split(':').pop());
let requested;

function makeImage(imageId, value, quality) {
  const pixels = new Int16Array(16).fill(value);

  return {
    imageId,
    imageQualityStatus: quality,
    width: 4,
    height: 4,
    rows: 4,
    columns: 4,
    numberOfComponents: 1,
    dataType: 'Int16Array',
    minPixelValue: value,
    maxPixelValue: value,
    sizeInBytes: pixels.byteLength,
    getPixelData: () => pixels,
    voxelManager: VoxelManager.createImageVoxelManager({
      width: 4,
      height: 4,
      numberOfComponents: 1,
      scalarData: pixels,
    }),
  };
}

const provider = (type, imageId) =>
  String(imageId).startsWith('stack:')
    ? {
        imagePlaneModule: {
          frameOfReferenceUID: 'frame',
          rows: 4,
          columns: 4,
          imageOrientationPatient: [1, 0, 0, 0, 1, 0],
          imagePositionPatient: [0, 0, sliceOf(imageId)],
          pixelSpacing: [1, 1],
          rowPixelSpacing: 1,
          columnPixelSpacing: 1,
        },
        imagePixelModule: {
          photometricInterpretation: 'MONOCHROME2',
          samplesPerPixel: 1,
          bitsAllocated: 16,
          bitsStored: 16,
          pixelRepresentation: 1,
        },
        generalSeriesModule: { modality: 'MR', seriesInstanceUID: 'stack' },
      }[type]
    : undefined;

beforeEach(() => {
  requested = [];
  metaData.addProvider(provider, 10000);
  imageLoader.registerImageLoader('stack', (imageId) => {
    requested.push(imageId);

    return {
      promise: Promise.resolve(
        makeImage(imageId, sliceOf(imageId) + 1, FULL_RESOLUTION)
      ),
    };
  });
});

afterEach(() => {
  cache.purgeCache();
  metaData.removeProvider(provider);
  imageLoader.unregisterAllImageLoaders();
});

const load = (ids) =>
  Promise.all(ids.map((imageId) => imageLoader.loadAndCacheImage(imageId)));
const voxels = (volume) =>
  imageIds.map((_, k) => volume.voxelManager.getAtIJK(1, 1, k));
const makeVolume = () =>
  volumeLoader.createAndCacheVolumeFromImagesSync('of-a-stack', imageIds);

describe('a volume over the images of a stack', () => {
  it('reads the images from the cache when all of them are there', async () => {
    await load(imageIds);
    const volume = makeVolume();

    expect(voxels(volume)).toEqual(FULL);
    // It has nothing to load, so it has no load state.
    expect(volume.loadStatus).toBeUndefined();
    expect(volume.getVoxelQuality().status).toBe(FULL_RESOLUTION);
  });

  it.each([
    ['a missing image', undefined],
    ['a reduced stage', LOSSY],
    ['the copy of a neighbour', ADJACENT_REPLICATE],
  ])(
    'says that it is not complete, and loads the rest, with %s',
    async (_name, quality) => {
      await load([imageIds[0], imageIds[3]]);
      if (quality) {
        cache.setPartialImage(imageIds[1], makeImage(imageIds[1], 9, quality));
        cache.setPartialImage(imageIds[2], makeImage(imageIds[2], 9, quality));
      }
      const volume = makeVolume();
      const between = quality ? 9 : null;

      expect(voxels(volume)).toEqual([1, between, between, 4]);
      expect(volume.loadStatus.loaded).toBe(false);
      expect(volume.getVoxelQuality().status).not.toBe(FULL_RESOLUTION);

      // As the mount of a pane does.
      requested = [];
      const { success } = await new Promise((resolve) => volume.load(resolve));

      expect(success).toBe(true);
      expect([...requested].sort()).toEqual([imageIds[1], imageIds[2]]);
      expect(voxels(volume)).toEqual(FULL);
      expect(volume.loadStatus.loaded).toBe(true);
      expect(volume.getVoxelQuality().status).toBe(FULL_RESOLUTION);
    }
  );

  it('loads a final image that is itself reduced again, in both functions', async () => {
    imageLoader.registerImageLoader('stack', (imageId) => ({
      promise: Promise.resolve(makeImage(imageId, 9, LOSSY)),
    }));
    await load(imageIds);

    expect(makeVolume().loadStatus.loaded).toBe(false);
    cache.removeVolumeLoadObject('of-a-stack');
    const { loadStatus } = await volumeLoader.createAndCacheVolumeFromImages(
      'of-a-stack',
      imageIds
    );
    expect(loadStatus.loaded).toBe(false);
  });

  it('is the volume that the asynchronous function then gives', async () => {
    const volume = makeVolume();

    await expect(
      volumeLoader.createAndCacheVolumeFromImages('of-a-stack', imageIds)
    ).resolves.toBe(volume);
  });

  it.each([
    ['a voxel', (volume, k) => volume.voxelManager.getAtIJK(1, 1, k)],
    [
      'a slice',
      (volume, sliceIndex) =>
        volume.voxelManager.getSliceData({ sliceIndex, slicePlane: 2 })[5],
    ],
    [
      'a line across the slices',
      (volume, k) =>
        volume.voxelManager.getSliceData({ sliceIndex: 1, slicePlane: 0 })[
          4 * k + 1
        ],
    ],
  ])(
    'reads %s from the better image as soon as the stack has it',
    async (_name, read) => {
      cache.setPartialImage(
        imageIds[1],
        makeImage(imageIds[1], 7, ADJACENT_REPLICATE)
      );
      const volume = makeVolume();

      expect(read(volume, 1)).toBe(7);
      cache.setPartialImage(imageIds[1], makeImage(imageIds[1], 8, LOSSY));
      expect(read(volume, 1)).toBe(8);
      // The stack scrolls there, and nobody loads the volume.
      await load([imageIds[1]]);
      expect(read(volume, 1)).toBe(2);
    }
  );
});
