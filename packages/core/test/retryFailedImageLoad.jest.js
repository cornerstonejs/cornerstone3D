import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';

import cache from '../src/cache/cache';
import eventTarget from '../src/eventTarget';
import Events from '../src/enums/Events';
import * as imageLoader from '../src/loaders/imageLoader';

const imageId = 'retry:1';

const createImage = () => {
  const pixels = Uint8Array.from([1, 2, 3, 4]);
  return {
    imageId,
    rows: 2,
    columns: 2,
    width: 2,
    height: 2,
    color: false,
    numberOfComponents: 1,
    sizeInBytes: pixels.byteLength,
    getPixelData: () => pixels,
  };
};

/**
 * A new load of an image whose load has just failed asks the loader again,
 * https://github.com/cornerstonejs/cornerstone3D/issues/811
 */
describe('a retry of a failed image load', () => {
  /** How each request ends, and how many there were. */
  let answers;
  let requests;
  let events;
  const note = ({ type }) => events.push(type);
  const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

  beforeEach(() => {
    requests = 0;
    events = [];
    answers = ['fail', 'image'];
    imageLoader.registerImageLoader('retry', () => {
      const answer = answers[requests++];
      return {
        promise: settled().then(() => {
          if (answer === 'fail') {
            throw new Error(`request ${requests} failed`);
          }
          return createImage();
        }),
      };
    });
    eventTarget.addEventListener(Events.IMAGE_LOADED, note);
    eventTarget.addEventListener(Events.IMAGE_LOAD_FAILED, note);
  });

  afterEach(() => {
    eventTarget.removeEventListener(Events.IMAGE_LOADED, note);
    eventTarget.removeEventListener(Events.IMAGE_LOAD_FAILED, note);
    imageLoader.unregisterAllImageLoaders();
    cache.purgeCache();
  });

  async function expectSecondRequest(retry) {
    const image = await retry;
    await settled();

    expect(requests).toBe(2);
    expect(events).toEqual([Events.IMAGE_LOAD_FAILED, Events.IMAGE_LOADED]);
    expect(cache.getImage(imageId)).toBe(image);

    // The image is in the cache until it leaves it, and is then fetched again
    answers.push('image');
    await imageLoader.loadAndCacheImage(imageId);
    expect(requests).toBe(2);
    cache.removeImageLoadObject(imageId);
    await imageLoader.loadAndCacheImage(imageId);
    expect(requests).toBe(3);
  }

  it('in a listener of IMAGE_LOAD_FAILED sends a request', async () => {
    const retry = new Promise((resolve, reject) => {
      const listener = () => {
        eventTarget.removeEventListener(Events.IMAGE_LOAD_FAILED, listener);
        imageLoader.loadAndCacheImage(imageId).then(resolve, reject);
      };
      eventTarget.addEventListener(Events.IMAGE_LOAD_FAILED, listener);
    });

    await expect(imageLoader.loadAndCacheImage(imageId)).rejects.toThrow(
      'request 1 failed'
    );
    await expectSecondRequest(retry);
  });

  it('where the failed promise is handled sends a request', async () => {
    const retry = imageLoader
      .loadAndCacheImage(imageId)
      .catch(() => imageLoader.loadAndCacheImage(imageId));

    await expectSecondRequest(retry);
  });

  it('fails when its own request fails', async () => {
    answers = ['fail', 'fail', 'image'];
    const load = () => imageLoader.loadAndCacheImage(imageId);

    await expect(load().catch(load)).rejects.toThrow('request 2 failed');
    await settled();

    expect(requests).toBe(2);
    expect(events).toEqual([
      Events.IMAGE_LOAD_FAILED,
      Events.IMAGE_LOAD_FAILED,
    ]);
    expect(cache.getImageLoadObject(imageId)).toBeUndefined();
  });
});
