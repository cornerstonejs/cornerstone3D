import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

import cache from '../src/cache/cache';
import eventTarget from '../src/eventTarget';
import Events from '../src/enums/Events';
import * as imageLoader from '../src/loaders/imageLoader';

const rows = 2;
const columns = 2;

/** What a loader of web images gives: RGB pixels, and no DICOM image frame. */
function createWebImage(imageId, overrides = {}) {
  const rgb = Uint8Array.from({ length: rows * columns * 3 }, (_, i) => i);

  return {
    imageId,
    rows,
    columns,
    width: columns,
    height: rows,
    color: true,
    rgba: false,
    numberOfComponents: 3,
    sizeInBytes: rgb.byteLength,
    getPixelData: () => rgb,
    ...overrides,
  };
}

describe('an image of a custom loader without an image frame', () => {
  const loaded = jest.fn();
  const failed = jest.fn();

  beforeEach(() => {
    loaded.mockClear();
    failed.mockClear();
    eventTarget.addEventListener(Events.IMAGE_LOADED, loaded);
    eventTarget.addEventListener(Events.IMAGE_LOAD_FAILED, failed);
  });

  afterEach(() => {
    eventTarget.removeEventListener(Events.IMAGE_LOADED, loaded);
    eventTarget.removeEventListener(Events.IMAGE_LOAD_FAILED, failed);
    imageLoader.unregisterAllImageLoaders();
    cache.purgeCache();
  });

  async function load(overrides) {
    imageLoader.registerImageLoader('web', (imageId) => ({
      promise: Promise.resolve(createWebImage(imageId, overrides)),
    }));
    const image = await imageLoader.loadAndCacheImage('web:1');
    await new Promise((resolve) => setTimeout(resolve, 10));

    return image;
  }

  it('fires IMAGE_LOADED and not IMAGE_LOAD_FAILED', async () => {
    const image = await load();

    expect(failed).not.toHaveBeenCalled();
    expect(loaded).toHaveBeenCalledTimes(1);
    expect(image.voxelManager.numberOfComponents).toBe(3);
    expect(Array.from(image.getPixelData())).toEqual(
      Array.from({ length: rows * columns * 3 }, (_, i) => i)
    );
  });

  it('still lets go of the pixels of an image frame that is there', async () => {
    const image = await load({ imageFrame: { pixelData: new Uint8Array(12) } });

    expect(loaded).toHaveBeenCalledTimes(1);
    expect(image.imageFrame.pixelData).toBeUndefined();
  });
});
