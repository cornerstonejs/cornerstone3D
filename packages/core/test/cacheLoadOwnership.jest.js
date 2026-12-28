import { describe, it, expect, jest } from '@jest/globals';

import { Cache } from '../src/cache/cache';
import eventTarget from '../src/eventTarget';
import Events from '../src/enums/Events';

function pendingLoad() {
  let resolve;
  let reject;
  const promise = new Promise((onSuccess, onError) => {
    resolve = onSuccess;
    reject = onError;
  });
  return { promise, resolve, reject, cancelFn: jest.fn() };
}

// A study can close between starting the request and receiving the result.
// Reopening it can put a new entry under precisely the same key.
describe.each([
  [
    'Image',
    Events.IMAGE_CACHE_IMAGE_ADDED,
    { imageId: 'same', sizeInBytes: 7 },
  ],
  [
    'Volume',
    Events.VOLUME_CACHE_VOLUME_ADDED,
    { volumeId: 'same', imageIds: ['slice'] },
  ],
  [
    'Geometry',
    Events.GEOMETRY_CACHE_GEOMETRY_ADDED,
    { geometryId: 'same', sizeInBytes: 7 },
  ],
])('%s cache entry ownership', (kind, event, data) => {
  function replaceBeforeCompletion() {
    const cache = new Cache();
    const first = pendingLoad();
    const second = pendingLoad();
    const put = (load) => cache[`put${kind}LoadObject`]('same', load);
    const get = () => cache[`get${kind}LoadObject`]('same');
    const oldWrite = put(first);
    cache[`remove${kind}LoadObject`]('same');
    expect(get()).toBeUndefined();
    expect(first.cancelFn).toHaveBeenCalledTimes(1);
    const newWrite = put(second);
    return { cache, first, second, oldWrite, newWrite, get };
  }

  it('ignores an old success after a key is reused', async () => {
    const { cache, first, second, oldWrite, newWrite, get } =
      replaceBeforeCompletion();
    const added = jest.fn();
    eventTarget.addEventListener(event, added);
    try {
      first.resolve(data);
      await oldWrite;
      expect(added).not.toHaveBeenCalled();
      expect(get()).toBe(second);
      expect(cache.getCacheSize()).toBe(0);
      second.resolve({ ...data });
      await newWrite;
      expect(added).toHaveBeenCalledTimes(1);
      expect(cache.getCacheSize()).toBe(kind === 'Image' ? 7 : 0);
    } finally {
      eventTarget.removeEventListener(event, added);
    }
  });

  it('keeps the replacement when the old load fails', async () => {
    const { first, second, oldWrite, newWrite, get } =
      replaceBeforeCompletion();
    const error = new Error('previous request failed');
    first.reject(error);
    // Geometry writes propagate loader errors. Images and volumes report
    // errors on the original load object only.
    if (kind === 'Geometry') {
      await expect(oldWrite).rejects.toBe(error);
    } else {
      await oldWrite;
    }
    expect(get()).toBe(second);
    second.resolve(data);
    await newWrite;
    expect(get()).toBe(second);
  });
});

it('cancels a volume request during purge before a volume object exists', async () => {
  const cache = new Cache();
  const load = pendingLoad();
  const written = cache.putVolumeLoadObject('pending', load);
  cache.purgeCache();
  expect(load.cancelFn).toHaveBeenCalledTimes(1);
  expect(cache.getVolumeLoadObject('pending')).toBeUndefined();
  load.resolve({ volumeId: 'pending', imageIds: [] });
  await written;
  expect(cache.getVolume('pending')).toBeUndefined();
});

it('notifies listeners exactly once for each purged image and volume', () => {
  const cache = new Cache();
  cache.putImageSync('frame', { imageId: 'frame', sizeInBytes: 1 });
  cache.putVolumeSync('series', { volumeId: 'series', imageIds: ['frame'] });
  const removed = jest.fn();
  const events = [
    Events.IMAGE_CACHE_IMAGE_REMOVED,
    Events.VOLUME_CACHE_VOLUME_REMOVED,
  ];
  events.forEach((event) => eventTarget.addEventListener(event, removed));
  try {
    cache.purgeCache();
    expect(removed.mock.calls.map(([event]) => event.type)).toEqual([
      Events.VOLUME_CACHE_VOLUME_REMOVED,
      Events.IMAGE_CACHE_IMAGE_REMOVED,
    ]);
  } finally {
    events.forEach((event) => eventTarget.removeEventListener(event, removed));
  }
});

it('avoids evicting the pending frame that is about to supply its pixels', async () => {
  const cache = new Cache();
  cache.setMaxCacheSize(12);
  const load = pendingLoad();
  const stored = cache.putImageLoadObject('early', load);
  cache.putImageSync('later', { imageId: 'later', sizeInBytes: 8 });
  const frame = { imageId: 'early', sizeInBytes: 8 };
  load.resolve(frame);
  await stored;
  expect(cache.getImage('early')).toBe(frame);
  expect(load.cancelFn).not.toHaveBeenCalled();
  expect(cache.getImage('later')).toBeUndefined();
  expect(cache.getCacheSize()).toBe(8);
});

it('evicts other frames before requested frames, visiting each only once', () => {
  const cache = new Cache();
  cache.setMaxCacheSize(12);
  cache.putImageSync('a', { imageId: 'a', sizeInBytes: 4 });
  cache.putImageSync('b', { imageId: 'b', sizeInBytes: 4 });
  const removed = jest.fn();
  eventTarget.addEventListener(Events.IMAGE_CACHE_IMAGE_REMOVED, removed);
  try {
    expect(cache.decacheIfNecessaryUntilBytesAvailable(10, ['b'])).toBe(12);
    expect(removed.mock.calls.map(([event]) => event.detail.imageId)).toEqual([
      'a',
      'b',
    ]);
  } finally {
    eventTarget.removeEventListener(Events.IMAGE_CACHE_IMAGE_REMOVED, removed);
  }
});

it('does not count an image retired by a listener while making room', async () => {
  const cache = new Cache();
  cache.setMaxCacheSize(10);
  cache.putImageSync('other', { imageId: 'other', sizeInBytes: 8 });
  const load = pendingLoad();
  const write = cache.putImageLoadObject('next', load);
  const onRemoved = ({ detail }) => {
    if (detail.imageId === 'other') {
      cache.removeImageLoadObject('next');
    }
  };
  eventTarget.addEventListener(Events.IMAGE_CACHE_IMAGE_REMOVED, onRemoved);
  try {
    load.resolve({ imageId: 'next', sizeInBytes: 8 });
    await write;
    expect(cache.getImageLoadObject('next')).toBeUndefined();
    expect(cache.getCacheSize()).toBe(0);
  } finally {
    eventTarget.removeEventListener(
      Events.IMAGE_CACHE_IMAGE_REMOVED,
      onRemoved
    );
  }
});
