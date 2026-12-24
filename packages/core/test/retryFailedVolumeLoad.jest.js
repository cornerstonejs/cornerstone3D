import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';

import cache from '../src/cache/cache';
import eventTarget from '../src/eventTarget';
import Events from '../src/enums/Events';
import {
  createAndCacheVolume,
  registerVolumeLoader,
} from '../src/loaders/volumeLoader';

const volumeId = 'retry:volume';

/**
 * As for images, a new load of a volume whose load has just failed asks the
 * loader again, https://github.com/cornerstonejs/cornerstone3D/issues/811
 */
describe('a retry of a failed volume load', () => {
  let requests;
  let failures;
  const note = ({ detail }) => failures.push(detail.error.message);

  beforeEach(() => {
    requests = 0;
    failures = [];
    registerVolumeLoader('retry', () => {
      const request = ++requests;
      return {
        promise: new Promise((_, reject) => {
          setTimeout(() => reject(new Error(`request ${request} failed`)), 5);
        }),
      };
    });
    eventTarget.addEventListener(Events.VOLUME_LOADED_FAILED, note);
  });

  afterEach(() => {
    eventTarget.removeEventListener(Events.VOLUME_LOADED_FAILED, note);
    cache.purgeCache();
  });

  it('in a listener of VOLUME_LOADED_FAILED sends a request', async () => {
    const retry = new Promise((resolve, reject) => {
      const listener = () => {
        eventTarget.removeEventListener(Events.VOLUME_LOADED_FAILED, listener);
        createAndCacheVolume(volumeId).then(resolve, reject);
      };
      eventTarget.addEventListener(Events.VOLUME_LOADED_FAILED, listener);
    });
    const first = createAndCacheVolume(volumeId);

    await expect(first).rejects.toThrow('request 1 failed');
    await expect(retry).rejects.toThrow('request 2 failed');

    expect(requests).toBe(2);
    expect(failures).toEqual(['request 1 failed', 'request 2 failed']);
    expect(cache.getVolumeLoadObject(volumeId)).toBeUndefined();
  });

  it('where the failed promise is handled sends a request', async () => {
    const load = () => createAndCacheVolume(volumeId);

    await expect(load().catch(load)).rejects.toThrow('request 2 failed');

    expect(requests).toBe(2);
    expect(failures).toEqual(['request 1 failed', 'request 2 failed']);
  });
});
