import { DecompressionStream } from 'node:stream/web';
import { cache, imageLoader, metaData, utilities } from '@cornerstonejs/core';
import {
  cornerstoneNiftiImageLoader,
  createNiftiImageIdsAndCacheMetadata,
  init,
} from '../src';

// NIfTI files behind `fetch` and `XMLHttpRequest`, for the real loader in jest.

const files = new Map();
/** The files whose download breaks off after the bytes that they have. */
const breaking = new Set();
/** The size of the first chunk of a URL, when it is not `CHUNK`. */
const firstChunks = new Map();
/** How many bytes the last `fetch` of a URL delivered. */
const sentBytes = new Map();
/** The bytes that a request delivers at a time. */
const CHUNK = 200;
let fileCount = 0;

/** Makes `fetch` and `XMLHttpRequest` answer with the files of `serve`. */
function installRequests() {
  // jsdom has none.
  global.DecompressionStream = DecompressionStream;
  global.fetch = async (url) => {
    const file = files.get(url);
    if (file instanceof Error) {
      throw file;
    }
    let sent = 0;
    return {
      ok: !!file,
      status: file ? 200 : 404,
      headers: { get: () => null },
      body: {
        getReader: () => ({
          read: async () => {
            if (sent >= file.byteLength) {
              if (breaking.has(url)) {
                throw new Error('connection lost');
              }
              return { done: true };
            }
            const size = sent ? CHUNK : (firstChunks.get(url) ?? CHUNK);
            const value = new Uint8Array(file.slice(sent, sent + size));
            sent += size;
            sentBytes.set(url, sent);
            return { done: false, value };
          },
        }),
      },
    };
  };
  global.XMLHttpRequest = class {
    listeners = {};
    open(_method, url) {
      this.url = url;
    }
    setRequestHeader() {}
    addEventListener(name, listener) {
      this.listeners[name] = listener;
    }
    removeEventListener(name) {
      delete this.listeners[name];
    }
    abort() {}
    send() {
      setTimeout(() => {
        const file = files.get(this.url);
        if (file instanceof Error) {
          this.status = 0;
          this.listeners.error?.({});
          return;
        }
        this.status = file ? 200 : 404;
        this.response = file ? file.slice(0) : new ArrayBuffer(8);
        this.listeners.load?.({});
      }, 0);
    }
  };
}

/**
 * Puts a file, or the error of its request, on a URL of its own.
 *
 * @param options.compressed - whether the file is a .nii.gz file
 * @param options.breaks - whether the download fails after the given bytes
 * @param options.firstChunk - how many bytes the first chunk has
 * @param options.url - the URL, for one that does not end in .nii or .nii.gz
 */
export function serve(
  file,
  {
    compressed = false,
    breaks = false,
    firstChunk,
    url = `https://nifti.test/file-${fileCount++}.nii${compressed ? '.gz' : ''}`,
  } = {}
) {
  if (file) {
    files.set(url, file);
  }
  if (breaks) {
    breaking.add(url);
  }
  if (firstChunk) {
    firstChunks.set(url, firstChunk);
  }
  return url;
}

export const bytesSent = (url) => sentBytes.get(url);

/** Changes what the next request of a URL gets. */
export function replaceFile(url, file) {
  files.set(url, file);
}

const provider = (type, imageId) =>
  utilities.genericMetadataProvider.get(type, imageId);

/** Sets up the real loader. Returns the function that undoes it. */
export function setupNiftiLoader() {
  installRequests();
  init({ beforeSend: () => ({}) });
  metaData.addProvider(provider, 10000);
  imageLoader.registerImageLoader('nifti', cornerstoneNiftiImageLoader);

  return () => {
    metaData.removeProvider(provider);
    cache.purgeCache();
    files.clear();
    sentBytes.clear();
    breaking.clear();
    firstChunks.clear();
  };
}

/** The image ids of a file, as an application gets them. */
export function imageIdsOf(file) {
  return createNiftiImageIdsAndCacheMetadata({ url: serve(file) });
}

export function loadImages(imageIds) {
  return Promise.all(
    imageIds.map((imageId) => imageLoader.loadAndCacheImage(imageId))
  );
}
