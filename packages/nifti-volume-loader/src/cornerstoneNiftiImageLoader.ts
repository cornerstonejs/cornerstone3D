// Here we ideally could have a server that responds with range reads,
// and we could use the fetch API to load the imageId for that specific slice.
// However, we can safely assume the server can only provide the whole volume at once.
// So, we just fetch the entire volume by streaming.
// We create images one by one when their corresponding slice is ready.
// We then create the image and let Cornerstone handle the texture upload and rendering.
import type { Types } from '@cornerstonejs/core';
import {
  Enums,
  eventTarget,
  metaData,
  triggerEvent,
  utilities,
} from '@cornerstonejs/core';
import * as NiftiReader from 'nifti-reader-js';
import { Events } from './enums';
import { modalityScaleNifti } from './helpers';
import { readNiftiHeader } from './helpers/readNiftiHeader';
import type { ScaledArrayType } from './helpers/scaledArrayType';
import { describeArrayType } from './helpers/scaledArrayType';
import { getOptions } from './internal';

const cs3dLogger = utilities.logger.niftiVolumeLoaderLog.getLogger(
  'cornerstoneNiftiImageLoader'
);

/** The scaled voxels of each file that images of the cache came from. */
const scalarDataByUrl = new Map<string, Promise<Types.PixelDataTypedArray>>();

async function fetchArrayBuffer({
  url,
  signal,
  onload,
}: {
  url: string;
  signal?: AbortSignal;
  onload?: () => void;
}): Promise<ArrayBuffer> {
  const xhr = new XMLHttpRequest();
  xhr.open('GET', url, true);

  const defaultHeaders = {} as Record<string, string>;
  const options = getOptions();

  const beforeSendHeaders = await options.beforeSend(xhr, defaultHeaders, url);

  const headers = Object.assign({}, defaultHeaders, beforeSendHeaders);

  xhr.responseType = 'arraybuffer';

  Object.keys(headers).forEach(function (key) {
    if (headers[key] === null) {
      return;
    }
    xhr.setRequestHeader(key, headers[key]);
  });

  return new Promise((resolve, reject) => {
    const onLoadHandler = function () {
      if (onload && typeof onload === 'function') {
        onload();
      }

      // Remove event listener for 'abort'
      if (signal) {
        signal.removeEventListener('abort', onAbortHandler);
      }

      // A URL that is not HTTP, such as a blob, has the status 0.
      if (xhr.status >= 400) {
        reject(new Error(`HTTP error! status: ${xhr.status} (${url})`));
        return;
      }

      resolve(xhr.response);
    };

    const onAbortHandler = () => {
      xhr.abort();

      // Remove event listener for 'load'
      xhr.removeEventListener('load', onLoadHandler);

      reject(new Error('Request aborted'));
    };

    xhr.addEventListener('load', onLoadHandler);
    xhr.addEventListener('error', () =>
      reject(new Error(`The request of ${url} failed`))
    );

    const onProgress = (loaded, total) => {
      const data = { url, loaded, total };
      triggerEvent(eventTarget, Events.NIFTI_VOLUME_PROGRESS, { data });
    };

    xhr.onprogress = function (e) {
      onProgress(e.loaded, e.total);
    };

    if (signal && signal.aborted) {
      xhr.abort();
      reject(new Error('Request aborted'));
    } else if (signal) {
      signal.addEventListener('abort', onAbortHandler);
    }

    xhr.send();
  });
}

export default function cornerstoneNiftiImageLoader(
  imageId: string
): Types.IImageLoadObject {
  const [url, frame] = imageId.substring(6).split('?frame=');
  // The volumes of a 4D file follow each other, so its frames do as well.
  const frameIndex = parseInt(frame, 10);

  const imagePixelModule = metaData.get(
    Enums.MetadataModules.IMAGE_PIXEL,
    imageId
  ) as Types.ImagePixelModule;

  const imagePlaneModule = metaData.get(
    Enums.MetadataModules.IMAGE_PLANE,
    imageId
  ) as Types.ImagePlaneModule;

  const promise = getScalarData(url).then(
    (scalarData) =>
      createImage(
        imageId,
        frameIndex,
        imagePixelModule,
        imagePlaneModule,
        scalarData
      ) as unknown as Types.IImage
  );

  return {
    promise,
    cancelFn: undefined, // TODO: add proper cancel function
    decache: () => {
      scalarDataByUrl.delete(url);
    },
  };
}

/** The voxels of a file, which its first slice loads for all of them. */
function getScalarData(url: string): Promise<Types.PixelDataTypedArray> {
  let scalarData = scalarDataByUrl.get(url);

  if (!scalarData) {
    scalarData = fetchScalarData(url);
    scalarDataByUrl.set(url, scalarData);
    // Every slice that waits gets the error, and the next request tries again.
    scalarData.catch(() => {
      if (scalarDataByUrl.get(url) === scalarData) {
        scalarDataByUrl.delete(url);
      }
    });
  }

  return scalarData;
}

async function fetchScalarData(
  url: string
): Promise<Types.PixelDataTypedArray> {
  let niftiBuffer = await fetchArrayBuffer({ url });

  const bytes = new Uint8Array(niftiBuffer);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    niftiBuffer = await decompressGzip(niftiBuffer);
  }

  if (!NiftiReader.isNIFTI(niftiBuffer)) {
    const errorMessage = 'The provided buffer is not a valid NIFTI file.';
    cs3dLogger.warn(errorMessage);
    throw new Error(errorMessage);
  }

  const niftiHeader = readNiftiHeader(niftiBuffer);
  const niftiImage = NiftiReader.readImage(niftiHeader, niftiBuffer);

  const { scalarData } = modalityScaleNifti(niftiHeader, niftiImage);
  const data = { volumeId: url };

  triggerEvent(eventTarget, Events.NIFTI_VOLUME_LOADED, { data });

  return scalarData;
}

/**
 * The header request can stop early, but the voxel request must validate
 * the gzip checksum and size before any slice can enter the image cache.
 * Allocate from the bytes actually produced, never the unverified trailer.
 */
async function decompressGzip(packed: ArrayBuffer): Promise<ArrayBuffer> {
  const { readable, writable } = new DecompressionStream('gzip');
  const writer = writable.getWriter();
  const reader = readable.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  async function write() {
    const bytes = new Uint8Array(packed);
    const chunkSize = 1024 * 1024;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      await writer.write(bytes.subarray(i, i + chunkSize));
    }
    await writer.close();
  }

  async function read() {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        return;
      }
      chunks.push(value);
      size += value.byteLength;
    }
  }

  // Drain the output while writing so backpressure cannot stall the stream.
  try {
    await Promise.all([write(), read()]);
  } catch (cause) {
    throw new Error('Damaged or incomplete gzip data in NIfTI file', { cause });
  }

  const unpacked = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    unpacked.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return unpacked.buffer;
}

function createImage(
  imageId: string,
  frameIndex: number,
  imagePixelModule: Types.ImagePixelModule,
  imagePlaneModule: Types.ImagePlaneModule,
  niftiScalarData: Types.PixelDataTypedArray
) {
  const { rows, columns } = imagePlaneModule;
  const numVoxels = rows * columns;
  const frameOffset = numVoxels * frameIndex;

  if (frameOffset + numVoxels > niftiScalarData.length) {
    throw new Error(
      `The NIfTI file ends before the last voxel of frame ${frameIndex} (${imageId})`
    );
  }

  const pixelData = new (niftiScalarData.constructor as {
    new (size: number): Types.PixelDataTypedArray;
  })(numVoxels);
  pixelData.set(niftiScalarData.subarray(frameOffset, frameOffset + numVoxels));

  // @ts-ignore
  const voxelManager = utilities.VoxelManager.createImageVoxelManager({
    width: columns,
    height: rows,
    numberOfComponents: 1,
    scalarData: pixelData,
  });

  const { minPixelValue, maxPixelValue } = getPixelRange(pixelData);
  const dataType = niftiScalarData.constructor.name as ScaledArrayType;
  // A NIfTI file states no window. An application can, from the source series.
  const voiLutModule = metaData.get(Enums.MetadataModules.VOI_LUT, imageId);

  // The header alone could only tell a type that is wide enough. Describe the
  // voxels as they are, for a volume that is made from now on.
  utilities.genericMetadataProvider.add(imageId, {
    type: Enums.MetadataModules.IMAGE_PIXEL,
    metadata: { ...imagePixelModule, ...describeArrayType(dataType) },
  });

  return {
    imageId,
    dataType,
    columnPixelSpacing: imagePlaneModule.columnPixelSpacing,
    columns: imagePlaneModule.columns,
    height: imagePlaneModule.rows,
    invert: imagePixelModule.photometricInterpretation === 'MONOCHROME1',
    rowPixelSpacing: imagePlaneModule.rowPixelSpacing,
    rows: imagePlaneModule.rows,
    sizeInBytes: rows * columns * niftiScalarData.BYTES_PER_ELEMENT,
    width: imagePlaneModule.columns,
    getPixelData: () => voxelManager.getScalarData(),
    getCanvas: undefined,
    numberOfComponents: 1,
    voxelManager,
    minPixelValue,
    maxPixelValue,
    windowCenter: utilities.asArrayFirst(voiLutModule?.windowCenter),
    windowWidth: utilities.asArrayFirst(voiLutModule?.windowWidth),
    voiLUTFunction: utilities.normalizeVOILUTFunction(
      voiLutModule?.voiLUTFunction
    ),
  };
}

/**
 * The lowest and the highest value of an image. The background of a map is
 * often NaN, which is no value that a window can start or end at.
 */
function getPixelRange(pixelData: Types.PixelDataTypedArray): {
  minPixelValue: number;
  maxPixelValue: number;
} {
  let minPixelValue = Infinity;
  let maxPixelValue = -Infinity;

  for (let i = 0; i < pixelData.length; i++) {
    const value = pixelData[i];

    if (Number.isFinite(value)) {
      minPixelValue = Math.min(minPixelValue, value);
      maxPixelValue = Math.max(maxPixelValue, value);
    }
  }

  return minPixelValue <= maxPixelValue
    ? { minPixelValue, maxPixelValue }
    : { minPixelValue: 0, maxPixelValue: 0 };
}
