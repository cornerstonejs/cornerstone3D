import { describe, it, expect, afterEach, jest } from '@jest/globals';

import cache from '../src/cache/cache';
import RequestType from '../src/enums/RequestType';
import * as imageLoader from '../src/loaders/imageLoader';
import imageLoadPoolManager from '../src/requestPool/imageLoadPoolManager';

function makeImage(imageId) {
  return {
    imageId,
    sizeInBytes: 4,
    getPixelData: () => new Uint8Array(4),
    voxelManager: {},
  };
}

function queuedImageIds() {
  const pool = imageLoadPoolManager.getRequestPool()[RequestType.Prefetch];
  return Object.values(pool)
    .flat()
    .map((request) => request.additionalDetails.imageId);
}

describe('cancelLoadImage', () => {
  const maxPrefetch = imageLoadPoolManager.getMaxSimultaneousRequests(
    RequestType.Prefetch
  );

  afterEach(() => {
    imageLoadPoolManager.clearRequestStack(RequestType.Prefetch);
    imageLoadPoolManager.setMaxSimultaneousRequests(
      RequestType.Prefetch,
      maxPrefetch
    );
    imageLoader.unregisterAllImageLoaders();
    cache.purgeCache();
  });

  it('does not throw for a cached image whose load object has no cancelFn', async () => {
    // The wadouri and wadors loaders return `cancelFn: undefined`.
    imageLoader.registerImageLoader('nocancel', (imageId) => ({
      promise: Promise.resolve(makeImage(imageId)),
      cancelFn: undefined,
    }));
    await imageLoader.loadAndCacheImage('nocancel:1');

    expect(() => imageLoader.cancelLoadImage('nocancel:1')).not.toThrow();
  });

  it('does not throw for an image put in the cache with putImageSync', () => {
    cache.putImageSync('local:1', makeImage('local:1'));

    expect(() => imageLoader.cancelLoadImage('local:1')).not.toThrow();
  });

  it('removes the queued requests of every image in cancelLoadImages', async () => {
    imageLoader.registerImageLoader('nocancel', (imageId) => ({
      promise: Promise.resolve(makeImage(imageId)),
      cancelFn: undefined,
    }));
    await imageLoader.loadAndCacheImage('nocancel:1');

    // Keep the requests queued instead of sending them.
    imageLoadPoolManager.setMaxSimultaneousRequests(RequestType.Prefetch, 0);
    ['nocancel:2', 'nocancel:3'].forEach((imageId) => {
      imageLoadPoolManager.addRequest(
        () => imageLoader.loadAndCacheImage(imageId),
        RequestType.Prefetch,
        { imageId }
      );
    });
    expect(queuedImageIds()).toEqual(['nocancel:2', 'nocancel:3']);

    expect(() =>
      imageLoader.cancelLoadImages(['nocancel:1', 'nocancel:2', 'nocancel:3'])
    ).not.toThrow();
    expect(queuedImageIds()).toEqual([]);
  });

  // Guards: these pass before and after the fix.
  it('calls the cancelFn of the load object when there is one', () => {
    const cancelFn = jest.fn();
    imageLoader.registerImageLoader('cancel', () => ({
      promise: new Promise(() => undefined),
      cancelFn,
    }));
    imageLoader.loadAndCacheImage('cancel:1');

    imageLoader.cancelLoadImage('cancel:1');

    expect(cancelFn).toHaveBeenCalledTimes(1);
  });

  it('does nothing for an image that is not in the cache', () => {
    expect(() => imageLoader.cancelLoadImage('missing:1')).not.toThrow();
    expect(() => imageLoader.cancelLoadImages([])).not.toThrow();
  });
});
