import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import cache from '../src/cache/cache';
import StreamingImageVolume from '../src/cache/classes/StreamingImageVolume';
import {
  createAndCacheLocalImage,
  loadAndCacheImage,
  registerImageLoader,
} from '../src/loaders/imageLoader';
import * as volumeLoader from '../src/loaders/volumeLoader';
import * as metaData from '../src/metaData';
import calculateSpacingBetweenImageIds from '../src/utilities/calculateSpacingBetweenImageIds';
import { createSubVolume } from '../src/utilities/createSubVolume';
import { buildPlanarImageData } from '../src/RenderingEngine/Viewports/Planar/planarImageData';
import { generateVolumePropsFromImageIds } from '../src/utilities/generateVolumePropsFromImageIds';
import VoxelManager from '../src/utilities/VoxelManager';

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

  const createStream = (ids) =>
    new StreamingImageVolume(generateVolumePropsFromImageIds(ids, 'pet'), {
      imageIds: ids,
      loadStatus: { loaded: false, callbacks: [] },
    });
  const sources = {
    'over cached images': async (ids) =>
      volumeLoader.createAndCacheVolumeFromImages('pet', ids),
    'that streams images which are in the cache': async (ids) => {
      const volume = createStream(ids);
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

    it.each([0, 1, 2])('is no SUV when image %i is not', async (odd) => {
      const ids = cacheImages((k) => (k === odd ? RESCALED : SUV));
      register(ids);

      expect((await sources[name](ids)).scaling).toBeUndefined();
    });

    it('keeps the ratios when the factor changes after the load', async () => {
      const ids = cacheImages(SUV);
      // Another patient weight gives other factors, with the ratio 1 to 4.
      register(ids, { suvbw: 0.8, suvlbm: 0.2 });

      expect((await sources[name](ids)).scaling).toEqual({
        PT: { suvbw: 0.5, suvbwToSuvlbm: 0.25 },
      });
    });

    it('is empty for a CT', async () => {
      const ids = cacheImages({ ...RESCALED, modality: 'CT' }, 'CT');

      expect((await sources[name](ids)).scaling).toBeUndefined();
    });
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

  describe('while its images load', () => {
    const ids = [0, 1, 2].map((k) => `slow:${k}`);
    let started;

    /** Scales as the metadata said when the load of the image began. */
    function loadImage(imageId) {
      const parameters = { ...RESCALED, ...factors.get(imageId) };
      const load = {};
      const promise = new Promise((resolve) => {
        load.finish = () =>
          resolve({
            imageId,
            rows: SIZE,
            columns: SIZE,
            sizeInBytes: 4 * SIZE * SIZE,
            dataType: 'Float32Array',
            numberOfComponents: 1,
            minPixelValue: 1,
            maxPixelValue: 1,
            preScale: {
              enabled: true,
              scaled: true,
              scalingParameters: parameters,
            },
            voxelManager: VoxelManager.createImageVoxelManager({
              width: SIZE,
              height: SIZE,
              numberOfComponents: 1,
              scalarData: new Float32Array(SIZE * SIZE).fill(1),
            }),
          });
      });
      started.push(load);
      return { promise };
    }

    const planes = (type, id) => {
      if (!ids.includes(id)) return;
      if (type === 'imagePixelModule')
        return {
          bitsAllocated: 16,
          bitsStored: 16,
          highBit: 15,
          pixelRepresentation: 0,
          samplesPerPixel: 1,
          photometricInterpretation: 'MONOCHROME2',
        };
      if (type === 'imagePlaneModule')
        return {
          frameOfReferenceUID: 'frame',
          rows: SIZE,
          columns: SIZE,
          imageOrientationPatient: AXIAL.slice(0, 6),
          imagePositionPatient: [0, 0, 3 * ids.indexOf(id)],
          pixelSpacing: [2, 2],
          rowPixelSpacing: 2,
          columnPixelSpacing: 2,
        };
    };

    beforeEach(() => {
      started = [];
      metaData.addProvider(planes, 20000);
      registerImageLoader('slow', loadImage);
      ids.forEach((id) => modalities.set(id, 'PT'));
    });
    afterEach(() => metaData.removeProvider(planes));

    async function finish() {
      started.splice(0).forEach((load) => load.finish());
      await new Promise((resolve) => setTimeout(resolve));
    }

    it('is known from the start when every image has a factor', async () => {
      register(ids);
      const volume = createStream(ids);
      volume.load();
      expect(volume.scaling.PT.suvbw).toBe(0.5);
      await finish();
      expect(volume.scaling.PT.suvbw).toBe(0.5);
    });

    it('is no SUV from the start when an image has no factor', () => {
      register(ids.slice(0, 2));
      const volume = createStream(ids);
      volume.load();
      expect(volume.scaling).toBeUndefined();
    });

    it('takes SUV back when a load from before the factor delivers', async () => {
      // A stack began to load this image before the factor was registered.
      const stack = loadAndCacheImage(ids[1]);
      register(ids);
      const volume = createStream(ids);
      volume.load();
      await finish();
      await stack;

      expect(cache.getImage(ids[1]).preScale.scalingParameters.suvbw).toBe(
        undefined
      );
      expect(volume.scaling).toBeUndefined();
    });

    it('is SUV again once the image was loaded with the factor', async () => {
      const stack = loadAndCacheImage(ids[1]);
      await finish();
      await stack;
      register(ids);
      const volume = createStream(ids);
      ids.forEach((id) => volume.getLoaderImageOptions(id));
      expect(volume.scaling).toBeUndefined();

      cache.removeImageLoadObject(ids[1], { force: true });
      volume.getLoaderImageOptions(ids[1]);
      expect(volume.scaling.PT.suvbw).toBe(0.5);
    });

    it('leaves the scaling that an application set', () => {
      const volume = createStream(ids);
      const own = { PT: { suvbw: 1 } };
      volume.scaling = own;
      ids.forEach((id) => volume.getLoaderImageOptions(id));

      expect(volume.scaling).toBe(own);
    });
  });
});

describe('the scaling in the image data of a stack pane', () => {
  const MODULE = { suvbw: 0.5, suvlbm: 0.25 };
  const RATIOS = { PT: { suvbwToSuvlbm: 0.5 } };

  it.each([
    ['is in SUV', { scaled: true, scalingParameters: { suvbw: 0.5 } }, RATIOS],
    ['was rescaled only', { scaled: true, scalingParameters: {} }, {}],
    // The loader does not say what it did, so the factors of the file count.
    ['states nothing', undefined, RATIOS],
  ])('gives the ratios of an image that %s', (_name, preScale, expected) => {
    const image = createAndCacheLocalImage('stack:0', {
      dimensions: [SIZE, SIZE],
      spacing: [2, 2],
      frameOfReferenceUID: 'frame',
      scalarData: new Float32Array(SIZE * SIZE),
    });
    modalities.set('stack:0', 'PT');
    factors.set('stack:0', MODULE);
    image.preScale = preScale;

    const imageData = buildPlanarImageData(image, 'frame');

    expect(imageData.scaling).toEqual(expected);
    expect(imageData.preScale).toBe(preScale);
  });
});
