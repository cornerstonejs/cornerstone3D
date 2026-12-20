import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';

import cache from '../src/cache/cache';
import eventTarget from '../src/eventTarget';
import Events from '../src/enums/Events';

describe('cache.decacheIfNecessaryUntilBytesAvailable', () => {
  let now;
  let defaultMaxCacheSize;
  let removed;
  const onRemoved = (evt) => removed.push(evt.detail.imageId);

  function putImage(imageId, sizeInBytes) {
    now += 1000;
    cache.putImageSync(imageId, { imageId, sizeInBytes });
  }

  beforeEach(() => {
    defaultMaxCacheSize = cache.getMaxCacheSize();
    cache.setMaxCacheSize(100);
    now = 1000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    removed = [];
    eventTarget.addEventListener(Events.IMAGE_CACHE_IMAGE_REMOVED, onRemoved);
  });

  afterEach(() => {
    eventTarget.removeEventListener(
      Events.IMAGE_CACHE_IMAGE_REMOVED,
      onRemoved
    );
    cache.purgeCache();
    cache.setMaxCacheSize(defaultMaxCacheSize);
    jest.restoreAllMocks();
  });

  it('purges the volume images after the other images without throwing', () => {
    putImage('other:1', 30);
    putImage('volume:1', 30);
    putImage('other:2', 30);

    // 10 free + 60 from the other images is not enough, so a volume image
    // must go too.
    let result;
    expect(() => {
      result = cache.decacheIfNecessaryUntilBytesAvailable(90, ['volume:1']);
    }).not.toThrow();

    expect(result).toBe(100);
    expect(cache.getCacheSize()).toBe(0);
    expect(cache.getImage('volume:1')).toBeUndefined();
  });

  // Guard: passes before and after the fix.
  it('keeps the volume images that are not needed to make room', () => {
    putImage('volume:1', 20);
    putImage('other:1', 20);
    putImage('volume:2', 20);
    putImage('volume:3', 20);

    // 20 free + 20 from other:1 is not enough; the oldest volume image goes.
    const result = cache.decacheIfNecessaryUntilBytesAvailable(60, [
      'volume:1',
      'volume:2',
      'volume:3',
    ]);

    expect(result).toBe(60);
    expect(cache.getImage('other:1')).toBeUndefined();
    expect(cache.getImage('volume:1')).toBeUndefined();
    expect(cache.getImage('volume:2')).toBeDefined();
    expect(cache.getImage('volume:3')).toBeDefined();
    expect(cache.getCacheSize()).toBe(40);
  });

  it('returns undefined instead of throwing when purging all images is not enough', () => {
    putImage('image:1', 30);
    putImage('image:2', 30);

    let result = 'not called';
    expect(() => {
      result = cache.decacheIfNecessaryUntilBytesAvailable(150);
    }).not.toThrow();

    expect(result).toBeUndefined();
    expect(cache.getCacheSize()).toBe(0);
    expect(cache.getImage('image:1')).toBeUndefined();
    expect(cache.getImage('image:2')).toBeUndefined();
  });

  it('never purges images that a volume shares', () => {
    putImage('shared:1', 40);
    putImage('image:1', 30);
    cache.setImageSharedCacheKey('shared:1', 'volume-a');

    expect(cache.decacheIfNecessaryUntilBytesAvailable(90)).toBeUndefined();
    expect(cache.getImage('shared:1')).toBeDefined();
    expect(cache.getImage('image:1')).toBeUndefined();
    expect(cache.getCacheSize()).toBe(40);

    // purgeCache in afterEach removes the shared image with force.
  });

  // Guards: these pass before and after the fix.
  it('removes the other images oldest first and stops once there is room', () => {
    putImage('other:1', 30);
    putImage('volume:1', 30);
    putImage('other:2', 30);

    const result = cache.decacheIfNecessaryUntilBytesAvailable(40, [
      'volume:1',
    ]);

    expect(result).toBe(40);
    expect(cache.getImage('other:1')).toBeUndefined();
    expect(cache.getImage('volume:1')).toBeDefined();
    expect(cache.getImage('other:2')).toBeDefined();
    expect(cache.getCacheSize()).toBe(60);
  });

  it('does nothing when there is already enough room', () => {
    putImage('image:1', 30);

    expect(cache.decacheIfNecessaryUntilBytesAvailable(70)).toBe(70);
    expect(cache.decacheIfNecessaryUntilBytesAvailable(0, [])).toBe(70);
    expect(cache.getImage('image:1')).toBeDefined();
    expect(removed).toEqual([]);
  });

  it('treats an empty volume image list like no list', () => {
    putImage('image:1', 30);
    putImage('image:2', 30);

    expect(cache.decacheIfNecessaryUntilBytesAvailable(60, [])).toBe(70);
    expect(cache.getImage('image:1')).toBeUndefined();
    expect(cache.getImage('image:2')).toBeDefined();
  });
});
