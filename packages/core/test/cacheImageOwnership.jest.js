import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';

import cache, { Cache } from '../src/cache/cache';
import ImageVolume from '../src/cache/classes/ImageVolume';
import StreamingDynamicImageVolume from '../src/cache/classes/StreamingDynamicImageVolume';
import StreamingImageVolume from '../src/cache/classes/StreamingImageVolume';
import volumeTextureStore from '../src/cache/volumeTextureStore';
import { ImageQualityStatus } from '../src/enums';
import Events from '../src/enums/Events';
import eventTarget from '../src/eventTarget';
import * as imageLoader from '../src/loaders/imageLoader';
import * as volumeLoader from '../src/loaders/volumeLoader';
import * as metaData from '../src/metaData';
import imageLoadPoolManager from '../src/requestPool/imageLoadPoolManager';
import VoxelManager from '../src/utilities/VoxelManager';
import imageRetrieveMetadataProvider from '../src/utilities/imageRetrieveMetadataProvider';

// Who keeps an image in the cache: each cached volume that contains it, whoever
// registered as a retainer, and for a derived image the cache itself until
// somebody releases it. Everything else goes when the cache needs the room.

const { ADJACENT_REPLICATE, LOSSY, FULL_RESOLUTION } = ImageQualityStatus;
const BYTES = 32; // of one image: 4 by 4 voxels of 16 bits
const maxCacheSize = cache.getMaxCacheSize();
const wait = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const sliceOf = (imageId) => Number(imageId.split(':').pop());
const series = (name, count) =>
  Array.from({ length: count }, (_, k) => `test:${name}:${k}`);
const cached = (imageIds) => imageIds.filter((id) => cache.getImage(id));

function makeImage(imageId, options = {}) {
  const { value = sliceOf(imageId) + 1, quality = FULL_RESOLUTION } = options;
  const pixels = new Int16Array(16).fill(value);

  return {
    imageId,
    imageQualityStatus: quality,
    referencedImageId: options.referencedImageId,
    width: 4,
    height: 4,
    rows: 4,
    columns: 4,
    numberOfComponents: 1,
    dataType: 'Int16Array',
    sizeInBytes: pixels.byteLength,
    getPixelData: () => pixels,
    imageFrame: { pixelData: pixels },
    voxelManager: VoxelManager.createImageVoxelManager({
      width: 4,
      height: 4,
      numberOfComponents: 1,
      scalarData: pixels,
    }),
  };
}

const geometry = (depth) => ({
  metadata: { FrameOfReferenceUID: 'frame' },
  dimensions: [4, 4, depth],
  spacing: [1, 1, 1],
  origin: [0, 0, 0],
  direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  dataType: 'Int16Array',
  numberOfComponents: 1,
});
const loadStatus = () => ({
  loadStatus: {
    loaded: false,
    loading: false,
    cancelled: false,
    callbacks: [],
  },
});

function cacheVolume(volumeId, imageIds, VolumeClass = ImageVolume) {
  const volume = new VolumeClass(
    { ...geometry(imageIds.length), volumeId, imageIds },
    loadStatus()
  );

  cache.putVolumeSync(volumeId, volume);

  return volume;
}

/** Loads other images until each evictable image had to go. */
async function fillTheCache() {
  cache.setMaxCacheSize(cache.getCacheSize() + 2 * BYTES);

  for (const imageId of series('filler', 12)) {
    await imageLoader.loadAndCacheImage(imageId);
    await wait(0);
  }
}

function voxels(volume) {
  // Read the images that the cache holds now, not the ones resolved before.
  volume.voxelManager.invalidateCache();

  return Array.from({ length: volume.dimensions[2] }, (_, k) =>
    volume.voxelManager.getAtIJK(1, 1, k)
  );
}

function listen(event) {
  const details = [];
  const listener = ({ detail }) => details.push(detail);

  eventTarget.addEventListener(event, listener);

  return {
    details,
    stop: () => eventTarget.removeEventListener(event, listener),
  };
}

const planes = (type, imageId) =>
  type === 'imagePlaneModule' && imageId?.startsWith('test:')
    ? {
        rows: 4,
        columns: 4,
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        pixelSpacing: [1, 1],
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        imagePositionPatient: [0, 0, sliceOf(imageId)],
        frameOfReferenceUID: 'frame',
      }
    : undefined;

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  metaData.addProvider(planes, 10000);
  imageLoader.registerImageLoader('test', (imageId) => ({
    promise: Promise.resolve(makeImage(imageId)),
  }));
});

afterEach(() => {
  cache.setMaxCacheSize(maxCacheSize);
  cache.purgeCache();
  volumeTextureStore.clear();
  imageLoader.unregisterAllImageLoaders();
  imageRetrieveMetadataProvider.clear();
  metaData.removeProvider(planes);
  jest.restoreAllMocks();
});

describe('the images of a cached volume', () => {
  it('keeps the images that arrive after the volume when another study fills the cache', async () => {
    cache.setMaxCacheSize(12 * BYTES); // one study and a half
    const first = cacheVolume('first', series('a', 8), StreamingImageVolume);
    first.load();
    await wait(20);
    const second = cacheVolume('second', series('b', 8), StreamingImageVolume);
    const exceeded = listen(Events.CACHE_SIZE_EXCEEDED);
    const failed = listen(Events.IMAGE_LOAD_ERROR);
    const results = [];
    second.load((result) => results.push(result));
    await wait(20);
    exceeded.stop();
    failed.stop();

    expect(voxels(first)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    // Nothing is left to evict, so the rest of the second study fails, and its
    // volume does not report the slices without voxels as loaded.
    expect(exceeded.details).toHaveLength(4);
    expect(failed.details.map(({ error }) => error.message)).toEqual(
      Array(4).fill(Events.CACHE_SIZE_EXCEEDED)
    );
    expect(results).toEqual([
      expect.objectContaining({ framesLoaded: 4, framesProcessed: 8 }),
    ]);
    expect(voxels(second).filter((value) => value !== null)).toHaveLength(4);
    expect(cache.getCacheSize()).toBe(12 * BYTES);
  });

  it('takes an image that fits after the cache refused it before', async () => {
    const [imageId] = series('a', 1);
    const volume = cacheVolume('volume', [imageId], StreamingImageVolume);
    const queued = [];
    const results = [];
    jest
      .spyOn(imageLoadPoolManager, 'addRequest')
      .mockImplementation((send) => queued.push(send));
    volume.load((result) => results.push(result));

    // A stack asks for the same image while the cache has no room for it.
    const refused = listen(Events.CACHE_SIZE_EXCEEDED);
    cache.setMaxCacheSize(1);
    await imageLoader.loadAndCacheImage(imageId);
    await wait(0);
    refused.stop();
    expect(refused.details).toHaveLength(1);
    expect(cache.getImage(imageId)).toBeUndefined();

    cache.setMaxCacheSize(maxCacheSize);
    queued.forEach((send) => send());
    await wait(20);

    expect(results).toEqual([expect.objectContaining({ success: true })]);
    expect(voxels(volume)).toEqual([1]);
  });

  it('evicts them once the volume left the cache', async () => {
    const imageIds = series('a', 4);
    cacheVolume('volume', imageIds, StreamingImageVolume).load();
    await wait(20);
    expect(imageIds.some((id) => cache.isImageEvictable(id))).toBe(false);

    cache.removeVolumeLoadObject('volume');

    expect(imageIds.every((id) => cache.isImageEvictable(id))).toBe(true);
    await fillTheCache();
    expect(cached(imageIds)).toEqual([]);
  });

  it('keeps a partial image that a volume shows', async () => {
    const [imageId] = series('a', 1);
    cacheVolume('volume', [imageId]);
    cache.setPartialImage(imageId, makeImage(imageId, { quality: LOSSY }));

    await fillTheCache();

    expect(cache.getImageQuality(imageId)).toBe(LOSSY);
  });

  it.each(['first', 'second'])(
    'hands shared images over when the %s of two volumes leaves',
    async (removed) => {
      const imageIds = series('shared', 4);
      const volumes = {};
      for (const imageId of imageIds) {
        await imageLoader.loadAndCacheImage(imageId);
      }
      volumes.first = cacheVolume('first', imageIds);
      volumes.second = cacheVolume('second', imageIds);
      const kept = removed === 'first' ? 'second' : 'first';
      volumes[kept].voxelManager.setAtIndex(5, 40);

      cache.removeVolumeLoadObject(removed);
      await fillTheCache();

      expect(voxels(volumes[kept])).toEqual([40, 2, 3, 4]);

      cache.removeVolumeLoadObject(kept);
      await fillTheCache();
      expect(cached(imageIds)).toEqual([]);
    }
  );

  it('gives an image back to the volume that claimed it', async () => {
    const imageIds = series('extra', 2);
    cacheVolume('owner', series('a', 1));
    for (const imageId of imageIds) {
      await imageLoader.loadAndCacheImage(imageId);
      cache.setImageSharedCacheKey(imageId, 'owner');
    }
    cacheVolume('other', imageIds);

    cache.removeVolumeLoadObject('other');
    expect(imageIds.some((id) => cache.isImageEvictable(id))).toBe(false);

    cache.removeVolumeLoadObject('owner');
    expect(imageIds.every((id) => cache.isImageEvictable(id))).toBe(true);
  });
});

describe('derived images', () => {
  const paint = (images) => images[1].voxelManager.setAtIndex(5, 1);

  it('stay until they are released, because no loader can bring them back', async () => {
    const images = imageLoader.createAndCacheDerivedLabelmapImages(
      series('ct', 4)
    );
    const imageIds = images.map(({ imageId }) => imageId);
    paint(images);

    await fillTheCache();
    expect(cached(imageIds)).toEqual(imageIds);
    expect(cache.getImage(imageIds[1]).voxelManager.getAtIndex(5)).toBe(1);

    cache.releaseImages([...imageIds, 'test:unknown:0']);
    await fillTheCache();
    expect(cached(imageIds)).toEqual([]);
  });

  it('can be removed at any time, and a purge takes them', () => {
    const [first] = imageLoader.createAndCacheDerivedLabelmapImages(
      series('ct', 2)
    );

    cache.removeImageLoadObject(first.imageId);
    expect(cache.getImage(first.imageId)).toBeUndefined();
    cache.purgeCache();
    expect(cache.getCacheSize()).toBe(0);
  });

  it.each([
    [
      'derived',
      () =>
        volumeLoader.createAndCacheDerivedLabelmapVolume('source', {
          volumeId: 'mask',
        }),
    ],
    [
      'local',
      () =>
        volumeLoader.createLocalLabelmapVolume(
          { ...geometry(4), referencedImageIds: series('ct', 4) },
          'mask'
        ),
    ],
  ])(
    'live as long as the %s volume that was made with them',
    async (_, make) => {
      const source = cacheVolume('source', series('ct', 4));
      const mask = make();
      mask.voxelManager.setAtIJK(1, 1, 2, 3);
      await fillTheCache();
      expect(voxels(mask)).toEqual([0, 0, 3, 0]);

      cache.removeVolumeLoadObject('mask');
      await fillTheCache();
      expect(cached(mask.imageIds)).toEqual([]);
      expect(cache.getVolume('source')).toBe(source);
    }
  );

  it.each([
    ['as deep', 4],
    ['deeper', 6],
    ['less deep', 2],
  ])(
    'make room for a volume that takes the id of a removed one: %s',
    async (_name, depth) => {
      const make = (count, value) =>
        volumeLoader.createLocalLabelmapVolume(
          {
            ...geometry(count),
            scalarData: new Uint8Array(16 * count).fill(value),
            referencedImageIds: series('ct', count),
          },
          'mask'
        );
      make(4, 1);
      cache.removeVolumeLoadObject('mask');

      const again = make(depth, 2);

      expect(voxels(again)).toEqual(Array(depth).fill(2));
      expect(cache.getImageByReferencedImageId('test:ct:1')).toBe(
        cache.getImage('mask_slice_1')
      );
      await fillTheCache();
      expect(voxels(again)).toEqual(Array(depth).fill(2));
    }
  );

  it('stay when a new volume wants the id of a removed one whose slices are in use', () => {
    const make = () =>
      volumeLoader.createLocalLabelmapVolume(
        { ...geometry(4), referencedImageIds: series('ct', 4) },
        'mask'
      );
    const { imageIds } = make();
    const slices = cached(imageIds);
    const release = cache.addImageRetainer(() => [imageIds[2]]);

    cache.removeVolumeLoadObject('mask');
    expect(make).toThrow('mask_slice_2 of an earlier volume');
    expect(cached(imageIds)).toEqual(slices);
    expect(cache.getVolume('mask')).toBeUndefined();

    release();
    expect(make().imageIds).toEqual(imageIds);
  });

  it('stay for a local volume that is not in the cache, until the application is done with it', async () => {
    const make = () =>
      volumeLoader.createLocalVolume('own', {
        ...geometry(4),
        scalarData: new Uint8Array(16 * 4).fill(7),
        preventCache: true,
      });
    const volume = make();

    await fillTheCache();
    expect(voxels(volume)).toEqual([7, 7, 7, 7]);
    // Another one must not take over its slices.
    expect(make).toThrow('is still in use');

    cache.releaseImages(volume.imageIds);
    await fillTheCache();
    expect(cached(volume.imageIds)).toEqual([]);
  });

  it('are not left behind by a call that does not fit or finds its volume id taken', () => {
    cacheVolume('source', series('ct', 4));
    cache.setMaxCacheSize(2 * 16); // two of four 8 bit masks
    expect(() =>
      imageLoader.createAndCacheDerivedLabelmapImages(series('ct', 4))
    ).toThrow(Events.CACHE_SIZE_EXCEEDED);
    expect(cache.getCacheSize()).toBe(0);

    cache.setMaxCacheSize(maxCacheSize);
    expect(() =>
      volumeLoader.createAndCacheDerivedLabelmapVolume('source', {
        volumeId: 'source',
      })
    ).toThrow('already in cache');
    cache.setMaxCacheSize(BYTES);
    expect(cache.isCacheable(BYTES)).toBe(true);
  });

  it('are kept by a retainer after their volume left, until it ends', async () => {
    cacheVolume('source', series('ct', 4));
    const mask = volumeLoader.createAndCacheDerivedLabelmapVolume('source', {
      volumeId: 'mask',
    });
    const held = new Set(mask.imageIds.slice(0, 2));
    const stop = cache.addImageRetainer(() => held);
    cache.removeVolumeLoadObject('mask');

    await fillTheCache();
    expect(cached(mask.imageIds)).toEqual([...held]);

    stop();
    await fillTheCache();
    expect(cached(mask.imageIds)).toEqual([]);
  });

  it('finds the newest image of a source that is still cached', () => {
    const put = (imageId, referencedImageId) =>
      cache.putImageSync(imageId, makeImage(imageId, { referencedImageId }));
    const found = () => cache.getImageByReferencedImageId('ct:0')?.imageId;
    put('mask:1', 'ct:0');
    put('mask:2', 'ct:0');
    put('mask:3', 'ct:0');
    put('mask:4', 'ct:1');

    cache.removeImageLoadObject('mask:1');
    expect(found()).toBe('mask:3');
    cache.removeImageLoadObject('mask:3');
    expect(found()).toBe('mask:2');
    cache.removeImageLoadObject('mask:2');
    expect(found()).toBeUndefined();
    expect(cache.getImageByReferencedImageId('ct:1')?.imageId).toBe('mask:4');
  });
});

describe('partial images', () => {
  const partial = (imageId, quality) => makeImage(imageId, { quality });

  it('evicts the copies that a cancelled load left, and nothing still loading', async () => {
    const own = new Cache();
    const pixels = makeImage('test:a:0');
    own.setMaxCacheSize(2 * BYTES);
    own.putImageSync('test:a:0', pixels);
    own.setPartialImage('test:a:1', partial('test:a:1', ADJACENT_REPLICATE));
    own.setPartialImage('test:a:2', partial('test:a:2', ADJACENT_REPLICATE));
    // The final request of the third slice is on its way.
    let finish;
    const promise = new Promise((resolve) => (finish = resolve));
    const stored = own.putImageLoadObject('test:a:2', { promise });
    await wait(2);

    own.putImageSync('test:b:0', makeImage('test:b:0'));
    own.putImageSync('test:b:1', makeImage('test:b:1'));
    await wait(2);
    own.putImageSync('test:b:2', makeImage('test:b:2'));

    expect(own.getImage('test:a:0')).toBeUndefined();
    expect(own.getImage('test:a:1')).toBeUndefined();
    expect(own.getImageQuality('test:a:2')).toBe(ADJACENT_REPLICATE);
    expect(own.getCacheSize()).toBe(2 * BYTES);

    finish(makeImage('test:a:2'));
    await stored;
    expect(own.getImageQuality('test:a:2')).toBe(FULL_RESOLUTION);
    expect(own.getCacheSize()).toBe(2 * BYTES);
  });

  /**
   * A volume of three slices with a lossy stage and then a final one, whose
   * requests wait for `ready`.
   */
  function loadInTwoStages(finalImage, ready = wait(2)) {
    imageRetrieveMetadataProvider.add('volume', {
      stages: [
        { id: 'lossy', retrieveType: 'lossy' },
        { id: 'final', retrieveType: 'final' },
      ],
      retrieveOptions: { lossy: { imageQualityStatus: LOSSY }, final: {} },
    });
    imageLoader.registerImageLoader('test', (imageId, { retrieveType }) => ({
      promise:
        retrieveType === 'lossy'
          ? Promise.resolve(
              makeImage(imageId, {
                value: sliceOf(imageId) + 10,
                quality: LOSSY,
              })
            )
          : ready.then(() => finalImage(imageId)),
    }));
    const volume = cacheVolume(
      'volume',
      series('stages', 3),
      StreamingImageVolume
    );
    volume.load();

    return volume;
  }

  it('keeps the lossy image of a slice whose final request fails, and loads it again', async () => {
    let fails = true;
    const finalImage = (imageId) => {
      if (fails && sliceOf(imageId) === 1) {
        throw new Error('HTTP 500');
      }
      return makeImage(imageId);
    };
    const volume = loadInTwoStages(finalImage);
    const [, failed] = volume.imageIds;
    await wait(30);

    expect(voxels(volume)).toEqual([1, 11, 3]);
    expect(cache.getImageQuality(failed)).toBe(LOSSY);
    expect(cache.isLoaded(failed)).toBe(false);
    expect(cache.getImage(failed).imageQualityPending).toBe(false);
    expect(cache.getCacheSize()).toBe(2 * BYTES);

    // The failed request is gone, so a new one reaches the loader.
    fails = false;
    await imageLoader.loadAndCacheImage(failed, {});
    await wait(0);
    expect(voxels(volume)).toEqual([1, 2, 3]);
    expect(cache.getCacheSize()).toBe(3 * BYTES);
  });

  it('keeps the lossy image of a slice whose final image does not fit', async () => {
    let answer;
    const volume = loadInTwoStages(
      (imageId) => makeImage(imageId),
      new Promise((resolve) => (answer = resolve))
    );
    await wait(20);
    expect(voxels(volume)).toEqual([10, 11, 12]);

    cache.setMaxCacheSize(BYTES);
    answer();
    await wait(20);

    // One final image fits, and it belongs to the volume.
    const values = voxels(volume);
    expect(values.filter((value) => value >= 10)).toHaveLength(2);
    expect(values).not.toContain(null);
    expect(cache.getCacheSize()).toBe(BYTES);
  });

  it('drops a request without a partial image, and leaves a newer entry alone', async () => {
    const own = new Cache();
    const failure = Promise.reject(new Error('HTTP 500'));
    failure.catch(() => undefined);
    await own.putImageLoadObject('test:a:0', { promise: failure });
    expect(own.getImageLoadObject('test:a:0')).toBeUndefined();

    let fail;
    const late = new Promise((_, reject) => (fail = reject));
    late.catch(() => undefined);
    const stored = own.putImageLoadObject('test:a:0', { promise: late });
    own.removeImageLoadObject('test:a:0');
    const image = makeImage('test:a:0');
    own.putImageSync('test:a:0', image);
    fail(new Error('late'));
    await stored;
    expect(own.getImage('test:a:0')).toBe(image);
    expect(own.isLoaded('test:a:0')).toBe(true);

    // A loader that resolves without an image must not block the next request.
    await own.putImageLoadObject('test:a:1', { promise: Promise.resolve() });
    expect(own.getImageLoadObject('test:a:1')).toBeUndefined();
  });
});

describe('ImageVolume.destroy', () => {
  it('keeps the voxels of the images, which a stack can still show', async () => {
    const imageIds = series('a', 4);
    const image = await imageLoader.loadAndCacheImage(imageIds[1]);
    const volume = cacheVolume('volume', imageIds, StreamingImageVolume);
    volume.load();
    await wait(20);

    volume.destroy();

    expect(image.getPixelData()[5]).toBe(2);
    expect(cache.getImage(imageIds[1])).toBe(image);
    expect(() => volume.destroy()).not.toThrow();
  });

  it('keeps the voxels of every phase of a 4D volume', async () => {
    const imageIdGroups = [series('p1', 2), series('p2', 2)];
    const imageIds = imageIdGroups.flat();
    const volume = new StreamingDynamicImageVolume(
      {
        ...geometry(2),
        volumeId: '4d',
        imageIds,
        imageIdGroups,
        splittingTag: 'phase',
        voxelManager: VoxelManager.createScalarDynamicVolumeVoxelManager({
          dimensions: [4, 4, 2],
          imageIdGroups,
          numberOfComponents: 1,
          dataType: 'Int16Array',
        }),
      },
      loadStatus()
    );
    cache.putVolumeSync('4d', volume);
    volume.load();
    await wait(20);

    volume.destroy();

    expect(imageIds.map((id) => cache.getImage(id).getPixelData()[5])).toEqual([
      1, 2, 1, 2,
    ]);
  });

  it('clears voxels that only the volume holds', () => {
    const voxelManager = VoxelManager.createScalarVolumeVoxelManager({
      dimensions: [4, 4, 1],
      scalarData: new Int16Array(16).fill(7),
      numberOfComponents: 1,
    });
    const volume = new ImageVolume({
      ...geometry(1),
      volumeId: 'own',
      imageIds: ['own:0'],
      voxelManager,
    });

    volume.destroy();

    expect(voxelManager.getAtIndex(5)).toBe(0);
  });

  it('leaves the textures of a newer volume with the same id alone', () => {
    const older = cacheVolume('same', series('a', 2));
    older.getFullResolutionTexture();
    cache.removeVolumeLoadObject('same');
    expect(older.textureSets).toHaveLength(0);
    const newer = cacheVolume('same', series('b', 2));
    const texture = newer.getFullResolutionTexture();

    older.destroy();

    expect(newer.vtkOpenGLTexture).toBe(texture);
    newer.destroy();
    expect(newer.textureSets).toHaveLength(0);
  });

  it('releases the textures of a volume that the cache does not hold', () => {
    const volume = cacheVolume('alone', series('a', 2));
    cache.removeVolumeLoadObject('alone');
    volume.getFullResolutionTexture();

    volume.destroy();

    expect(volume.textureSets).toHaveLength(0);
  });
});
