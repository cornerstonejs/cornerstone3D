import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';

import cache from '../src/cache/cache';
import eventTarget from '../src/eventTarget';
import Events from '../src/enums/Events';
import * as imageLoader from '../src/loaders/imageLoader';

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeImage(imageId, sizeInBytes) {
  // A voxelManager keeps the loader from building one from pixel data.
  return { imageId, sizeInBytes, voxelManager: {} };
}

// Lets the cache's promise handlers run.
function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('cache with a load that finishes after its entry was replaced', () => {
  let loads;
  let added;
  const onAdded = (evt) => added.push(evt.detail.image);

  beforeEach(() => {
    loads = [];
    added = [];
    imageLoader.registerImageLoader('deferred', () => {
      const load = deferred();
      loads.push(load);
      return { promise: load.promise };
    });
    eventTarget.addEventListener(Events.IMAGE_CACHE_IMAGE_ADDED, onAdded);
  });

  afterEach(() => {
    eventTarget.removeEventListener(Events.IMAGE_CACHE_IMAGE_ADDED, onAdded);
    cache.purgeCache();
    // Undo any leaked size so a failure does not cascade into later tests.
    cache.decrementImageCacheSize(cache.getCacheSize());
    imageLoader.unregisterAllImageLoaders();
  });

  it('counts only the current load after removeImageLoadObject and a new request', async () => {
    const imageId = 'deferred:A';
    const firstPromise = imageLoader.loadAndCacheImage(imageId);
    cache.removeImageLoadObject(imageId);
    const secondPromise = imageLoader.loadAndCacheImage(imageId);
    expect(loads).toHaveLength(2);

    loads[0].resolve(makeImage(imageId, 60));
    await firstPromise;
    await flush();
    loads[1].resolve(makeImage(imageId, 60));
    const image = await secondPromise;
    await flush();

    expect(cache.getImage(imageId)).toBe(image);
    expect(cache.getCacheSize()).toBe(60);
    expect(added).toHaveLength(1);
    expect(added[0].image).toBe(image);

    cache.purgeCache();
    expect(cache.getCacheSize()).toBe(0);
  });

  it('counts only the current load when the old load finishes last', async () => {
    const imageId = 'deferred:A';
    const firstPromise = imageLoader.loadAndCacheImage(imageId);
    cache.removeImageLoadObject(imageId);
    const secondPromise = imageLoader.loadAndCacheImage(imageId);

    loads[1].resolve(makeImage(imageId, 60));
    const image = await secondPromise;
    await flush();
    loads[0].resolve(makeImage(imageId, 60));
    await firstPromise;
    await flush();

    expect(cache.getImage(imageId)).toBe(image);
    expect(cache.getCacheSize()).toBe(60);
    expect(added).toHaveLength(1);

    cache.removeImageLoadObject(imageId);
    expect(cache.getCacheSize()).toBe(0);
  });

  it('counts only the current load after purgeCache and a new request', async () => {
    const imageId = 'deferred:A';
    const firstPromise = imageLoader.loadAndCacheImage(imageId);
    cache.purgeCache();
    const secondPromise = imageLoader.loadAndCacheImage(imageId);

    loads[0].resolve(makeImage(imageId, 60));
    loads[1].resolve(makeImage(imageId, 60));
    await Promise.all([firstPromise, secondPromise]);
    await flush();

    expect(cache.getCacheSize()).toBe(60);

    cache.purgeCache();
    expect(cache.getCacheSize()).toBe(0);
  });

  it('counts only the current load after setPartialImage removed the load object', async () => {
    const imageId = 'deferred:A';
    const firstPromise = imageLoader.loadAndCacheImage(imageId);
    // Keeps the entry in the cache but lets a new load replace it.
    cache.setPartialImage(imageId, undefined, true);
    const secondPromise = imageLoader.loadAndCacheImage(imageId);
    expect(loads).toHaveLength(2);

    loads[0].resolve(makeImage(imageId, 60));
    loads[1].resolve(makeImage(imageId, 60));
    const [, image] = await Promise.all([firstPromise, secondPromise]);
    await flush();

    expect(cache.getImage(imageId)).toBe(image);
    expect(cache.getCacheSize()).toBe(60);

    cache.purgeCache();
    expect(cache.getCacheSize()).toBe(0);
  });

  it('caches the current load when the old load would not fit next to it', async () => {
    const defaultMaxCacheSize = cache.getMaxCacheSize();
    cache.setMaxCacheSize(100);
    const exceeded = [];
    const onExceeded = (evt) => exceeded.push(evt.detail.imageId);
    eventTarget.addEventListener(Events.CACHE_SIZE_EXCEEDED, onExceeded);

    try {
      const imageId = 'deferred:A';
      const firstPromise = imageLoader.loadAndCacheImage(imageId);
      cache.removeImageLoadObject(imageId);
      const secondPromise = imageLoader.loadAndCacheImage(imageId);

      loads[0].resolve(makeImage(imageId, 60));
      await firstPromise;
      await flush();
      loads[1].resolve(makeImage(imageId, 60));
      const image = await secondPromise;
      await flush();

      expect(exceeded).toEqual([]);
      expect(cache.getImage(imageId)).toBe(image);
    } finally {
      eventTarget.removeEventListener(Events.CACHE_SIZE_EXCEEDED, onExceeded);
      cache.setMaxCacheSize(defaultMaxCacheSize);
    }
  });

  // Guards: these pass before and after the fix.

  it('counts a load that finishes normally', async () => {
    const imageId = 'deferred:B';
    const image = await Promise.all([
      imageLoader.loadAndCacheImage(imageId),
      flush().then(() => loads[0].resolve(makeImage(imageId, 40))),
    ]).then(([img]) => img);
    await flush();

    expect(cache.getImage(imageId)).toBe(image);
    expect(cache.getCacheSize()).toBe(40);
    expect(added).toHaveLength(1);
  });

  it('ignores a removed load that is not requested again', async () => {
    const imageId = 'deferred:C';
    const promise = imageLoader.loadAndCacheImage(imageId);
    cache.removeImageLoadObject(imageId);

    loads[0].resolve(makeImage(imageId, 40));
    await promise;
    await flush();

    expect(cache.getImage(imageId)).toBeUndefined();
    expect(cache.getCacheSize()).toBe(0);
    expect(added).toHaveLength(0);
  });

  it('caches a new load that follows a partial image', async () => {
    const imageId = 'deferred:D';
    const partial = makeImage(imageId, 10);
    cache.setPartialImage(imageId, partial);
    expect(cache.getImage(imageId)).toBe(partial);

    const promise = imageLoader.loadAndCacheImage(imageId, {
      priority: 0,
      requestType: 'prefetch',
      ignoreCache: true,
    });
    loads[0].resolve(makeImage(imageId, 40));
    const image = await promise;
    await flush();

    expect(cache.getImage(imageId)).toBe(image);
    expect(cache.getCacheSize()).toBe(40);
  });

  it('caches an image put with putImageSync', () => {
    const image = makeImage('sync:E', 30);
    cache.putImageSync('sync:E', image);

    expect(cache.getImage('sync:E')).toBe(image);
    expect(cache.getCacheSize()).toBe(30);
  });
});
