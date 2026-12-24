import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import {
  addAddProvider,
  addTyped,
  getTyped,
  removeAllProviders,
} from '../src/metaData';
import { registerDefaultProviders } from '../src/registerDefaultProviders';
import {
  clearCacheData,
  fromAsyncLookup,
  getCacheData,
} from '../src/utilities/metadataProvider/cacheData';
import { MetadataModules } from '../src/enums';

const NativePromise = globalThis.Promise;
const { NATURALIZED } = MetadataModules;
const imageId = 'wadouri:https://example.com/image.dcm';
const natural = { SOPInstanceUID: '1.2.3', Rows: 2 };

// zone.js, which Angular uses, puts its own class in the place of the global
// Promise. A native async function still returns a native promise, and that one
// is no instance of the class.
describe('a promise that is no instance of the global Promise', () => {
  beforeEach(() => {
    removeAllProviders();
    clearCacheData();
    registerDefaultProviders();
    globalThis.Promise = class ZoneAwarePromise extends NativePromise {};
  });

  afterEach(() => {
    globalThis.Promise = NativePromise;
  });

  it('gives its value to the cache of a lookup', async () => {
    const found = fromAsyncLookup('lookup', imageId, () =>
      NativePromise.resolve(natural)
    );

    expect(getCacheData('lookup', imageId)).toBeUndefined();
    expect(await found).toBe(natural);
    expect(getCacheData('lookup', imageId)).toBe(natural);
  });

  it('gives its value to NATURALIZED once a file is read', async () => {
    // Runs before the reader of the files and after the cache.
    addAddProvider(NATURALIZED, () => NativePromise.resolve(natural), {
      priority: 40_000,
    });

    const added = addTyped(NATURALIZED, imageId, { part10Buffer: 'a file' });

    expect(getTyped(NATURALIZED, imageId)).toBeUndefined();
    expect(await added).toBe(natural);
    expect(getTyped(NATURALIZED, imageId)).toBe(natural);
  });

  it('leaves a plain value as it is', () => {
    expect(fromAsyncLookup('lookup', imageId, () => natural)).toBe(natural);
    expect(getCacheData('lookup', imageId)).toBe(natural);
  });
});
