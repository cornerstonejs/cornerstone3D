import { describe, it, expect, afterEach, jest } from '@jest/globals';

import cache from '../src/cache/cache';
import eventTarget from '../src/eventTarget';
import Events from '../src/enums/Events';
import * as imageLoader from '../src/loaders/imageLoader';
import * as volumeLoader from '../src/loaders/volumeLoader';

// Jest fails the running test on an unhandled promise rejection. Each test
// waits for pending rejections to be reported before it ends.
function flushRejections() {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

describe('loadAndCacheImage', () => {
  afterEach(() => {
    imageLoader.unregisterAllImageLoaders();
    cache.purgeCache();
  });

  it('leaves no unhandled rejection when the image fails to load', async () => {
    imageLoader.registerImageLoader('failing', () => ({
      promise: Promise.reject(new Error('network error')),
    }));

    await expect(imageLoader.loadAndCacheImage('failing:1')).rejects.toThrow(
      'network error'
    );
    await flushRejections();

    expect(cache.getImageLoadObject('failing:1')).toBeUndefined();
  });

  it('fires CACHE_SIZE_EXCEEDED instead of an unhandled rejection when the image does not fit', async () => {
    const image = {
      imageId: 'large:1',
      sizeInBytes: cache.getMaxCacheSize() + 1,
    };
    imageLoader.registerImageLoader('large', () => ({
      promise: Promise.resolve(image),
    }));
    const onCacheSizeExceeded = jest.fn();
    eventTarget.addEventListener(
      Events.CACHE_SIZE_EXCEEDED,
      onCacheSizeExceeded
    );

    await expect(imageLoader.loadAndCacheImage('large:1')).resolves.toBe(image);
    await flushRejections();

    eventTarget.removeEventListener(
      Events.CACHE_SIZE_EXCEEDED,
      onCacheSizeExceeded
    );
    expect(onCacheSizeExceeded).toHaveBeenCalledTimes(1);
    expect(cache.getImageLoadObject('large:1')).toBeUndefined();
  });
});

describe('a request that cannot start', () => {
  afterEach(() => {
    imageLoader.unregisterAllImageLoaders();
    cache.purgeCache();
  });

  it.each([
    ['a loader that throws', 'throwing:1', 'no metadata'],
    ['a scheme without a loader', 'unknown:1', 'No image loader found'],
  ])('rejects, and can run again: %s', async (_name, imageId, message) => {
    let isBroken = true;
    const image = { imageId, sizeInBytes: 1, voxelManager: {} };
    const loader = () => {
      if (isBroken) {
        throw new Error('no metadata');
      }

      return { promise: Promise.resolve(image) };
    };
    const failed = jest.fn();

    imageLoader.registerImageLoader('throwing', loader);
    eventTarget.addEventListener(Events.IMAGE_LOAD_FAILED, failed);

    for (const load of [imageLoader.loadImage, imageLoader.loadAndCacheImage]) {
      await expect(load(imageId)).rejects.toThrow(message);
    }
    await flushRejections();
    eventTarget.removeEventListener(Events.IMAGE_LOAD_FAILED, failed);
    expect(failed).toHaveBeenCalledTimes(2);
    expect(cache.getImageLoadObject(imageId)).toBeUndefined();

    isBroken = false;
    imageLoader.registerImageLoader('unknown', loader);
    await expect(imageLoader.loadAndCacheImage(imageId)).resolves.toBe(image);
  });
});

describe('createAndCacheVolume', () => {
  afterEach(() => {
    cache.purgeCache();
  });

  it('leaves no unhandled rejection when the volume fails to load', async () => {
    volumeLoader.registerVolumeLoader('failing', () => ({
      promise: Promise.reject(new Error('network error')),
    }));

    await expect(
      volumeLoader.createAndCacheVolume('failing:1')
    ).rejects.toThrow('network error');
    await flushRejections();

    expect(cache.getVolumeLoadObject('failing:1')).toBeUndefined();
  });
});
