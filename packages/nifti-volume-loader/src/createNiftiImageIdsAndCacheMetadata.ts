import * as NiftiReader from 'nifti-reader-js';
import { eventTarget, triggerEvent, utilities } from '@cornerstonejs/core';
import type { mat3 } from 'gl-matrix';
import { rasToLps } from './helpers/convert';
import Events from './enums/Events';
import { NIFTI_LOADER_SCHEME } from './constants';
import makeVolumeMetadata from './helpers/makeVolumeMetadata';
import {
  NIFTI1_HEADER_SIZE,
  NIFTI2_HEADER_SIZE,
  readNiftiHeader,
} from './helpers/readNiftiHeader';
import type { ScaledArrayType } from './helpers/scaledArrayType';
import {
  describeArrayType,
  getScaledArrayType,
} from './helpers/scaledArrayType';
import { getOptions } from './internal';

const cs3dLogger = utilities.logger.niftiVolumeLoaderLog.getLogger(
  'createNiftiImageIdsAndCacheMetadata'
);

export const urlsMap = new Map();
const HEADER_CHECK_SIZE = Math.max(NIFTI1_HEADER_SIZE, NIFTI2_HEADER_SIZE);

// Note: I spent several hours attempting to use the stream request in dicomImageLoader,
// but I couldn't make the decompression work properly and eventually gave up.
// For some reason, fflate and pako cannot decompress stream data, returning undefined.
// The decompression stream I'm using here also doesn't work correctly
// with the streamRequest in dicomImageLoader for an unknown reason.
export async function fetchArrayBuffer({
  url,
  onProgress,
  controller,
  onLoad,
  onHeader,
  loadFullVolume = false,
}) {
  let receivedData = new Uint8Array(0);
  let niftiHeader = null;
  const sliceInfo = null;
  let contentLength;
  const receivedLength = 0;
  const signal = controller.signal;

  const options = getOptions();
  const defaultHeaders = {} as Record<string, string>;
  const beforeSendHeaders = await options.beforeSend?.(
    null,
    defaultHeaders,
    url
  );

  const headers = Object.assign({}, defaultHeaders, beforeSendHeaders);

  Object.keys(headers).forEach(function (key) {
    if (headers[key] === null) {
      headers[key] = undefined;
    }
  });

  try {
    const response = await fetch(url, { signal, headers });
    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    contentLength = response.headers.get('Content-Length');

    const reader = response.body.getReader();
    const start = await readStart(reader);
    // The URL does not tell: a blob URL has no file name, and a server may
    // unpack a .gz file on the way.
    const isCompressed = start[0] === 0x1f && start[1] === 0x8b;

    const decompressionStream = isCompressed
      ? new DecompressionStream('gzip')
      : null;
    const decompressionWriter = decompressionStream
      ? decompressionStream.writable.getWriter()
      : null;

    const reading = readStream(
      reader,
      start,
      decompressionWriter,
      isCompressed,
      receivedLength,
      processChunk,
      controller
    );

    if (isCompressed) {
      // A failed download ends the decompressed stream as well.
      reading.catch((error) =>
        decompressionWriter.abort(error).catch(() => {})
      );

      const decompressedStream = decompressionStream.readable.getReader();

      // eslint-disable-next-line no-constant-condition
      while (true) {
        const { done, value } = await decompressedStream.read();
        if (done) {
          break;
        }
        processChunk(value);
        if (niftiHeader && !loadFullVolume) {
          controller.abort(); // Abort the fetch request once the header is retrieved
          break;
        }
      }
    } else {
      await reading;
    }

    // A small file ends before it reaches the size of the longest header.
    if (!loadFullVolume && !niftiHeader) {
      niftiHeader = handleNiftiHeader(receivedData);
      onHeader?.(niftiHeader);
    }

    if (onLoad && typeof onLoad === 'function') {
      onLoad();
    }
    return { data: receivedData, headerInfo: niftiHeader, sliceInfo };
  } catch (error) {
    // @ts-ignore
    if (error.name === 'AbortError') {
      cs3dLogger.info('Fetch aborted');
    } else {
      cs3dLogger.error('Fetch error:', error);
    }
    throw error;
  }

  function processChunk(chunk) {
    appendData(chunk);
    if (onProgress && typeof onProgress === 'function') {
      onProgress(receivedLength, contentLength);
    }
  }

  function appendData(data) {
    const newData = new Uint8Array(receivedData.length + data.length);
    newData.set(receivedData);
    newData.set(data, receivedData.length);
    receivedData = newData;

    if (
      !loadFullVolume &&
      !niftiHeader &&
      receivedData.length >= HEADER_CHECK_SIZE
    ) {
      niftiHeader = handleNiftiHeader(receivedData);
      // The header is all that is needed, also when it cannot be used.
      controller.abort();

      // create imageIds and cache metadata
      onHeader?.(niftiHeader);
    }
  }
}

/** The first bytes of a file: two at least, unless the file is shorter. */
async function readStart(reader): Promise<Uint8Array> {
  let start = new Uint8Array(0);

  while (start.length < 2) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    const longer = new Uint8Array(start.length + value.length);
    longer.set(start);
    longer.set(value, start.length);
    start = longer;
  }

  return start;
}

async function readStream(
  reader,
  start: Uint8Array,
  decompressionWriter,
  isCompressed,
  receivedLength,
  processChunk,
  controller
) {
  let next = { done: false, value: start };

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const { done, value } = next;
    if (done) {
      if (isCompressed) {
        decompressionWriter.close();
      }
      break;
    }

    receivedLength += value.length;

    if (isCompressed) {
      await decompressionWriter.write(value);
    } else {
      processChunk(value);
    }

    if (controller.signal.aborted) {
      break;
    }

    next = await reader.read();
  }
}

function handleNiftiHeader(data): {
  dimensions: number[];
  numDimensionGroups: number;
  direction: mat3;
  isValid: boolean;
  message: string;
  origin: number[];
  version: number;
  orientation: number[];
  spacing: number[];
  header: unknown;
  arrayType: ScaledArrayType;
} {
  if (data.length < NIFTI1_HEADER_SIZE) {
    // @ts-ignore
    return { isValid: false, message: 'Not enough data to check header' };
  }

  try {
    const headerBuffer = data.slice(0, HEADER_CHECK_SIZE).buffer;
    const header = readNiftiHeader(headerBuffer);
    const version = NiftiReader.isNIFTI2(headerBuffer) ? 2 : 1;
    const { orientation, origin, spacing } = rasToLps(header);
    // The loader scales the voxels, so the metadata describes the scaled ones.
    const arrayType = getScaledArrayType(header);
    const { dimensions, direction } = makeVolumeMetadata(
      header,
      orientation,
      describeArrayType(arrayType).pixelRepresentation
    );

    return {
      dimensions,
      numDimensionGroups: header.dims[4],
      direction,
      isValid: true,
      message: `Valid Nifti-${version} header detected`,
      origin,
      version,
      orientation,
      spacing,
      header,
      arrayType,
    };
  } catch (error) {
    // @ts-ignore
    return {
      isValid: false,
      message: `Error reading Nifti header: ${(error as Error).message}`,
    };
  }
}

async function fetchAndAllocateNiftiVolume(url) {
  const niftiURL = url;

  const onProgress = (loaded, total) => {
    const data = { volumeId: url, loaded, total };
    triggerEvent(eventTarget, Events.NIFTI_VOLUME_PROGRESS, { data });
  };

  const onLoad = () => {
    const data = { volumeId: url };
    triggerEvent(eventTarget, Events.NIFTI_VOLUME_LOADED, { data });
  };

  const controller = new AbortController();

  urlsMap.set(niftiURL, { controller, loading: true });

  const niftiHeader = (await new Promise((resolve, reject) => {
    fetchArrayBuffer({
      url: niftiURL,
      onProgress,
      controller,
      onLoad,
      onHeader: resolve, // Pass the resolve function to handle image IDs
    }).catch(reject);
  }).finally(() => urlsMap.delete(niftiURL))) as {
    dimensions: number[];
    numDimensionGroups: number;
    direction: mat3;
    isValid: boolean;
    message: string;
    origin: number[];
    version: number;
    orientation: number[];
    spacing: number[];
    header: unknown;
    arrayType: ScaledArrayType;
  };

  const {
    dimensions,
    numDimensionGroups,
    direction,
    isValid,
    message,
    origin,
    version,
    header,
    spacing,
    arrayType,
  } = niftiHeader;

  if (!isValid) {
    throw new Error(`${message} (${niftiURL})`);
  }

  const numSlices = dimensions[2];
  const numImages = numSlices * numDimensionGroups;
  const imageIds = [];
  for (let i = 0; i < numImages; i++) {
    const imageId = `nifti:${niftiURL}?frame=${i}`;
    const sliceIndex = i % numSlices;
    imageIds.push(imageId);

    const imageOrientationPatient = [
      direction[0],
      direction[1],
      direction[2],
      direction[3],
      direction[4],
      direction[5],
    ];

    const precision = 6;
    // The slices lie one after the other along the third axis of the file.
    const imagePositionPatient = origin.map((value, axis) =>
      parseFloat(
        (value + sliceIndex * direction[6 + axis] * spacing[2]).toFixed(
          precision
        )
      )
    );
    // Create metadata for the image
    const imagePlaneMetadata = {
      frameOfReferenceUID: '1.2.840.10008.1.4',
      rows: dimensions[1],
      columns: dimensions[0],
      imageOrientationPatient,
      rowCosines: direction.slice(0, 3),
      columnCosines: direction.slice(3, 6),
      imagePositionPatient,
      sliceThickness: spacing[2],
      sliceLocation: origin[2] + sliceIndex * spacing[2],
      pixelSpacing: [spacing[1], spacing[0]],
      rowPixelSpacing: spacing[1],
      columnPixelSpacing: spacing[0],
    };

    const imagePixelMetadata = {
      samplesPerPixel: 1,
      photometricInterpretation: 'MONOCHROME2',
      rows: dimensions[1],
      columns: dimensions[0],
      ...describeArrayType(arrayType),
      planarConfiguration: 0,
      pixelAspectRatio: '1\\1',
      redPaletteColorLookupTableDescriptor: [],
      greenPaletteColorLookupTableDescriptor: [],
      bluePaletteColorLookupTableDescriptor: [],
      redPaletteColorLookupTableData: [],
      greenPaletteColorLookupTableData: [],
      bluePaletteColorLookupTableData: [],
      smallestPixelValue: undefined,
      largestPixelValue: undefined,
    };

    const generalSeriesMetadata = {
      // modality: 'MR',
      // seriesInstanceUID: '1.2.840.10008.1.4',
      // seriesNumber: 1,
      // studyInstanceUID: '1.2.840.10008.1.4',
      seriesDate: new Date(),
      seriesTime: new Date(),
    };

    utilities.genericMetadataProvider.add(imageId, {
      type: 'imagePixelModule',
      metadata: imagePixelMetadata,
    });

    utilities.genericMetadataProvider.add(imageId, {
      type: 'imagePlaneModule',
      metadata: imagePlaneMetadata,
    });

    utilities.genericMetadataProvider.add(imageId, {
      type: 'generalSeriesModule',
      metadata: generalSeriesMetadata,
    });

    if (numDimensionGroups > 1) {
      // The volumes of a file differ in time, or in another way that the header
      // does not name. This number tells them apart for `splitImageIdsBy4DTags`,
      // by which a dynamic volume makes its dimension groups.
      utilities.genericMetadataProvider.add(imageId, {
        type: 'TemporalPositionIdentifier',
        metadata: Math.floor(i / numSlices) + 1,
      });
    }

    utilities.genericMetadataProvider.add(imageId, {
      type: 'niftiVersion',
      metadata: {
        version,
      },
    });

    // @ts-ignore
    utilities.genericMetadataProvider.addRaw(imageId, {
      type: 'niftiHeader',
      metadata: {
        header,
      },
    });
  }

  return imageIds;
}

/**
 * Reads the header of a NIfTI file, and stores the metadata of its images.
 *
 * A file of four dimensions gives the images of all its volumes, in the order of
 * the file: every slice of the first volume, then every slice of the second one.
 * They are the images of a 4D series. The dynamic volume loader
 * (`cornerstoneStreamingDynamicImageVolume:`) makes a dimension group of each
 * volume, and `utilities.splitImageIdsBy4DTags` gives the images of each.
 *
 * @param options.url - the URL of the .nii or .nii.gz file
 * @returns the image ids
 * @throws when the request fails, and when the file cannot be shown: it is no
 * NIfTI file, its voxels have an unsupported type, or it has more than four
 * dimensions
 */
async function createNiftiImageIdsAndCacheMetadata({ url }) {
  const imageIds = await fetchAndAllocateNiftiVolume(url);
  return imageIds;
}

export { createNiftiImageIdsAndCacheMetadata };
