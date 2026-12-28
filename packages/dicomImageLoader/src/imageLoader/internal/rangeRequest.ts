import type { Types, Enums } from '@cornerstonejs/core';
import { logging } from '@cornerstonejs/metadata';
import { getOptions } from './options';
import promiseFrom from './promiseFrom';
import type { DownloadWatch } from './watchDownload';
import type {
  LoaderXhrRequestError,
  LoaderXhrRequestPromise,
} from '../../types';
import getRetrieveValue from './getRetrieveValue';
import {
  DEFAULT_CHUNK_SIZE,
  DEFAULT_INITIAL_CHUNK_SIZE,
} from './retrieveDefaults';
import extractMultipart from '../wadors/extractMultipart';
import { getImageQualityStatus } from '../wadors/getImageQualityStatus';
import type { CornerstoneWadoRsLoaderOptions } from '../wadors/loadImage';

const log = logging.loaderLog.getLogger('rangeRequest');

type RangeRetrieveOptions = Types.RangeRetrieveOptions;

/**
 * Performs a range request to fetch part of an encoded image, typically
 * so that partial resolution images can be fetched.
 * The configuration of exactly what is requested is based on the transfer
 * syntax provided.
 * Note this generates 1 response for each call, and those reponses may or may
 * not be combined with each other depending on the configuration applied.
 *
 * * HTJ2K Streaming TSUID -> Use actual range requests, and set it up for streaming
 *   image decoding of byte range requests
 * * JLS and Non-streaming HTJ2K -> Use a sub-resolution (or thumbnail) endpoint
 *   followed by normal endpoint
 *
 * @param url - including an fsiz parameter
 * @param imageId - to fetch for
 * @param defaultHeaders  - to add to the request
 * @param watch - learns when the request is sent and when data arrives
 * @returns Compressed image data
 */
export default function rangeRequest(
  url: string,
  imageId: string,
  defaultHeaders: Record<string, string> = {},
  options: CornerstoneWadoRsLoaderOptions = {},
  watch?: DownloadWatch
): LoaderXhrRequestPromise<{
  contentType: string;
  pixelData: Uint8Array;
  imageQualityStatus: Enums.ImageQualityStatus;
  percentComplete: number;
  extractDone: boolean;
}> {
  const globalOptions = getOptions();
  const { retrieveOptions = {} as RangeRetrieveOptions, streamingData } =
    options;
  const chunkSize =
    streamingData.chunkSize ||
    getRetrieveValue<number>(imageId, retrieveOptions, 'chunkSize') ||
    DEFAULT_CHUNK_SIZE;
  const initialChunkSize =
    streamingData.initialChunkSize ||
    getRetrieveValue<number>(imageId, retrieveOptions, 'initialChunkSize') ||
    DEFAULT_INITIAL_CHUNK_SIZE;

  const errorInterceptor = (err) => {
    if (typeof globalOptions.errorInterceptor === 'function') {
      const error = new Error('request failed') as LoaderXhrRequestError;
      error.status = err?.status;
      globalOptions.errorInterceptor(error);
    } else {
      log.warn('rangeRequest:Caught', err);
    }
  };

  // Make the request for the streamable image frame (i.e. HTJ2K)
  const promise = promiseFrom<{
    contentType: string;
    pixelData: Uint8Array;
    percentComplete: number;
    imageQualityStatus: Enums.ImageQualityStatus;
    extractDone: boolean;
  }>(async (resolve, reject) => {
    try {
      const beforeSendHeaders = await globalOptions.beforeSend?.(
        null,
        imageId,
        defaultHeaders,
        {}
      );
      const headers = Object.assign({}, defaultHeaders, beforeSendHeaders);

      Object.keys(headers).forEach(function (key) {
        if (headers[key] === null || headers[key] === undefined) {
          delete headers[key];
        }
      });

      if (!streamingData.encodedData) {
        streamingData.chunkSize = chunkSize;
        streamingData.initialChunkSize = initialChunkSize;
        streamingData.rangesFetched = 0;
      }
      const byteRange = getByteRange(streamingData, retrieveOptions);

      const { encodedData, responseHeaders } = await fetchRangeAndAppend(
        url,
        headers,
        byteRange,
        streamingData,
        watch
      );

      // Resolve promise with the first range, so it can be passed through to
      // cornerstone via the usual image loading pathway. All subsequent
      // ranges will be passed and decoded via events.
      const contentType = responseHeaders.get('content-type');
      const { totalBytes } = streamingData;
      const doneAllBytes = totalBytes === encodedData.byteLength;
      const extract = extractMultipart(contentType, encodedData, {
        isPartial: !doneAllBytes,
      });
      const extractDone = doneAllBytes || extract.extractDone;

      // Allow over-writing the done status to indicate complete on partial
      const imageQualityStatus = getImageQualityStatus(
        retrieveOptions,
        extractDone
      );
      resolve({
        ...extract,
        extractDone,
        imageQualityStatus,
        percentComplete: extractDone
          ? 100
          : (encodedData.byteLength * 100) / totalBytes,
      });
    } catch (err) {
      errorInterceptor(err);
      log.error(err);
      reject(err);
    }
  });

  return promise;
}

async function fetchRangeAndAppend(
  url: string,
  headers: Record<string, string>,
  range: [number, number | ''],
  streamingData,
  watch?: DownloadWatch
) {
  if (range) {
    headers = Object.assign(headers, {
      Range: `bytes=${range[0]}-${range[1]}`,
    });
  }
  let { encodedData } = streamingData;
  if (range[1] && encodedData?.byteLength > range[1]) {
    return streamingData;
  }
  watch?.onSent();
  const response = await fetch(url, {
    headers,
    signal: undefined,
  });

  const { status } = response;

  if (status === 416 && encodedData) {
    // No byte follows the ones received before, so they are the whole frame.
    streamingData.totalBytes = encodedData.byteLength;
    return streamingData;
  }
  if (status !== 200 && status !== 206) {
    throw Object.assign(
      new Error(`Couldn't retrieve ${url} got status ${status}`),
      { status }
    );
  }

  const responseArrayBuffer = await response.arrayBuffer();
  watch?.onData();
  const responseTypedArray = new Uint8Array(responseArrayBuffer);

  // A server can ignore Range and return the whole representation. Never
  // prepend bytes from an earlier 206 to that response.
  if (status === 200) {
    streamingData.encodedData = responseTypedArray;
    streamingData.responseHeaders = response.headers;
    streamingData.totalBytes = responseTypedArray.byteLength;
    streamingData.rangesFetched = 1;
    return streamingData;
  }

  // Append new data
  let newByteArray: Uint8Array;
  if (encodedData) {
    newByteArray = new Uint8Array(
      encodedData.length + responseTypedArray.length
    );
    newByteArray.set(encodedData, 0);
    newByteArray.set(responseTypedArray, encodedData.length);
    streamingData.rangesFetched = 1;
  } else {
    newByteArray = new Uint8Array(responseTypedArray.length);
    newByteArray.set(responseTypedArray, 0);
    streamingData.rangesFetched++;
  }
  streamingData.encodedData = encodedData = newByteArray;
  streamingData.responseHeaders = response.headers;

  // A server that does not know the length sends an asterisk: `bytes 0-99/*`.
  const contentRange = response.headers.get('Content-Range');
  const totalBytes = Number(contentRange?.split('/')[1]);
  if (totalBytes) {
    streamingData.totalBytes = totalBytes;
  } else if (range[1] === '' || encodedData?.length < range[1]) {
    streamingData.totalBytes = encodedData.byteLength;
  } else {
    streamingData.totalBytes = Number.MAX_SAFE_INTEGER;
  }

  return streamingData;
}

/**
 * End offset, exclusive, of the range identified by rangeIndex.
 *
 * Range 0 covers the initial chunk and every range after it adds a full
 * chunkSize, so the boundaries are 128k, 256k, 384k ... on the defaults. The
 * two sizes are separate options because the first range is buying time to
 * first image and the rest are buying refinement, even where, as now, the
 * defaults give them the same value.
 */
function rangeEndOffset(
  rangeIndex: number,
  initialChunkSize: number,
  chunkSize: number
) {
  return initialChunkSize + rangeIndex * chunkSize;
}

function getByteRange(
  streamingData,
  retrieveOptions: RangeRetrieveOptions
): [number, number | ''] {
  const {
    totalBytes,
    encodedData,
    chunkSize = DEFAULT_CHUNK_SIZE,
    initialChunkSize = DEFAULT_INITIAL_CHUNK_SIZE,
  } = streamingData;
  const { rangeIndex = 0 } = retrieveOptions;
  if (rangeIndex === -1 && (!totalBytes || !encodedData)) {
    return [0, ''];
  }
  if (rangeIndex === -1 || encodedData?.byteLength > totalBytes - chunkSize) {
    return [encodedData?.byteLength || 0, ''];
  }
  // Note the byte range is inclusive at both ends and zero based,
  // so the byteLength is the next index to fetch.
  return [
    encodedData?.byteLength || 0,
    rangeEndOffset(rangeIndex, initialChunkSize, chunkSize) - 1,
  ];
}
