import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import cache from '../src/cache/cache';
import StreamingImageVolume from '../src/cache/classes/StreamingImageVolume';
import { createAndCacheLocalImage } from '../src/loaders/imageLoader';
import * as volumeLoader from '../src/loaders/volumeLoader';
import * as metaData from '../src/metaData';
import calculateSpacingBetweenImageIds from '../src/utilities/calculateSpacingBetweenImageIds';
import { createSubVolume } from '../src/utilities/createSubVolume';
import { generateVolumePropsFromImageIds } from '../src/utilities/generateVolumePropsFromImageIds';

// What a volume says of its source: where its slices lie, and whether its values
// are SUV. The measurements of tools print a unit from it.

const SIZE = 4;
const AXIAL = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const factors = new Map();
const modalities = new Map();
const provider = (type, id) => {
  if (type === 'scalingModule') return factors.get(id);
  if (type === 'generalSeriesModule' && modalities.has(id))
    return { modality: modalities.get(id), seriesInstanceUID: 'series' };
};

beforeEach(() => metaData.addProvider(provider, 20000));
afterEach(() => {
  cache.purgeCache();
  metaData.removeProvider(provider);
  factors.clear();
  modalities.clear();
});

describe('the slices of a volume that an application makes', () => {
  function make({ count = 3, spacing = [2, 2, 5], ...options } = {}) {
    return volumeLoader.createLocalVolume('local', {
      dimensions: [SIZE, SIZE, count],
      spacing,
      origin: [10, 20, 30],
      direction: AXIAL,
      metadata: { FrameOfReferenceUID: 'frame' },
      scalarData: new Float32Array(SIZE * SIZE * count),
      ...options,
    });
  }
  const planeOf = (id) => metaData.get('imagePlaneModule', id);

  it('lie next to each other along the axis of the volume', () => {
    // The columns run down, so the slices go from front to back.
    const { imageIds, imageData } = make({
      direction: [1, 0, 0, 0, 0, -1, 0, 1, 0],
    });
    const positions = imageIds.map((id) => planeOf(id).imagePositionPatient);

    expect(positions).toEqual([
      [10, 20, 30],
      [10, 25, 30],
      [10, 30, 30],
    ]);
    imageIds.forEach((_, k) =>
      expect(Array.from(imageData.indexToWorld([0, 0, k]))).toEqual(
        positions[k]
      )
    );
  });

  it('state their distance, also when there is only one', () => {
    for (const spacing of [
      [2, 2, 5],
      [0.5, 0.5, 0.5],
    ]) {
      cache.purgeCache();
      const { imageIds } = make({ count: 1, spacing });

      expect(planeOf(imageIds[0]).spacingBetweenSlices).toBe(spacing[2]);
      expect(calculateSpacingBetweenImageIds(imageIds)).toBe(spacing[2]);
    }
  });

  it('give their places to a labelmap derived from the volume', () => {
    make();
    const { imageIds } = volumeLoader.createAndCacheDerivedLabelmapVolume(
      'local',
      { volumeId: 'labels' }
    );

    expect(imageIds.map((id) => planeOf(id).imagePositionPatient[2])).toEqual([
      30, 35, 40,
    ]);
  });
});

describe('the scaling of a PET volume', () => {
  /** Caches three images as the loader leaves them.
   * @param used - the parameters that the loader used, or false when it did not
   * scale the image */
  function cacheImages(used, modality = 'PT') {
    return [0, 1, 2].map((k) => {
      const id = `pet:${k}`;
      const parameters = typeof used === 'function' ? used(k) : used;
      modalities.set(id, modality);
      const image = createAndCacheLocalImage(id, {
        dimensions: [SIZE, SIZE],
        spacing: [2, 2],
        origin: [0, 0, 3 * k],
        direction: AXIAL,
        frameOfReferenceUID: 'frame',
        scalarData: new Float32Array(SIZE * SIZE).fill(k + 1),
      });
      if (parameters !== false)
        image.preScale = {
          enabled: true,
          scaled: true,
          ...(parameters && { scalingParameters: parameters }),
        };
      return id;
    });
  }
  const RESCALED = { modality: 'PT', rescaleSlope: 2, rescaleIntercept: 0 };
  const SUV = { ...RESCALED, suvbw: 0.5 };
  const register = (ids, factor = { suvbw: 0.5, suvlbm: 0.25 }) =>
    ids.forEach((id) => factors.set(id, factor));

  const sources = {
    'over cached images': async (ids) =>
      volumeLoader.createAndCacheVolumeFromImages('pet', ids),
    'that streams images which are in the cache': async (ids) => {
      const volume = new StreamingImageVolume(
        generateVolumePropsFromImageIds(ids, 'pet'),
        { imageIds: ids, loadStatus: { loaded: false, callbacks: [] } }
      );
      ids.forEach((id) => volume.getLoaderImageOptions(id));
      return volume;
    },
  };

  describe.each(Object.keys(sources))('%s', (name) => {
    it('is the factor that the loader used', async () => {
      const ids = cacheImages(SUV);
      register(ids);
      const volume = await sources[name](ids);

      expect(volume.scaling).toEqual({
        PT: { suvbw: 0.5, suvbwToSuvlbm: 0.5 },
      });
      expect(volume.isPreScaled).toBe(true);
    });

    it.each([
      ['only rescaled the images', RESCALED],
      ['left the images alone', false],
      ['had a factor of 0', { ...RESCALED, suvbw: 0 }],
    ])('is no SUV when the loader %s', async (_name, used) => {
      const ids = cacheImages(used);
      // The application registers a factor when the pixels are already there.
      register(ids);

      expect((await sources[name](ids)).scaling).toBeUndefined();
    });

    it('follows the metadata for a loader that states no parameters', async () => {
      const ids = cacheImages(undefined);
      register(ids);

      expect((await sources[name](ids)).scaling.PT.suvbw).toBe(0.5);
    });

    it('is empty for a CT', async () => {
      const ids = cacheImages({ ...RESCALED, modality: 'CT' }, 'CT');

      expect((await sources[name](ids)).scaling).toBeUndefined();
    });
  });

  it('is no SUV when one of the cached images is not', async () => {
    const ids = cacheImages((k) => (k === 1 ? RESCALED : SUV));

    expect((await sources['over cached images'](ids)).scaling).toBeUndefined();
  });

  it('is the one of the source in a sub-volume', async () => {
    const ids = cacheImages(SUV);
    const source = await sources['over cached images'](ids);
    const part = createSubVolume(
      'pet',
      { minX: 0, maxX: 1, minY: 0, maxY: 1, minZ: 1, maxZ: 2 },
      { targetBuffer: { type: 'Float32Array' } }
    );

    expect(part.voxelManager.getAtIJK(0, 0, 0)).toBe(2);
    expect(part.scaling).toEqual(source.scaling);
  });
});
