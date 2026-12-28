/* eslint-disable complexity */
import bilinear from './shared/scaling/bilinear';
import replicate from './shared/scaling/replicate';
import { expose, transfer } from 'comlink';

import decodeLittleEndian from './shared/decoders/decodeLittleEndian';
import decodeBigEndian from './shared/decoders/decodeBigEndian';
import decodeRLE from './shared/decoders/decodeRLE';
import decodeJPEGBaseline8Bit from './shared/decoders/decodeJPEGBaseline8Bit';
// import decodeJPEGBaseline12Bit from './shared/decoders/decodeJPEGBaseline12Bit';
import decodeJPEGBaseline12Bit from './shared/decoders/decodeJPEGBaseline12Bit-js';
import decodeJPEGLossless from './shared/decoders/decodeJPEGLossless';
import decodeJPEGLS from './shared/decoders/decodeJPEGLS';
import decodeJPEG2000 from './shared/decoders/decodeJPEG2000';
import decodeHTJ2K from './shared/decoders/decodeHTJ2K';
import decodeEncapsulatedUncompressed from './shared/decoders/decodeEncapsulatedUncompressed';
import decodeDeflatedFrame from './shared/decoders/decodeDeflatedFrame';
import decodeJPEGXL from './shared/decoders/decodeJPEGXL';
// Note that the scaling is pixel value scaling, which is applying a modality LUT
import applyModalityLUT from './shared/scaling/scaleArray';
import { setWasmBasePathFromConfig } from './shared/wasmBasePath';
import getMinMax from './shared/getMinMax';
import getPixelDataTypeFromMinMax, {
  validatePixelDataType,
  pixelArrayTypes,
  targetView,
} from './shared/getPixelDataTypeFromMinMax';
import {
  getScalingMode,
  hasNonIntegerScaling,
} from './shared/scaling/getScalingMode';
import isColorImage from './shared/isColorImage';
import normalizeStoredPixelData from './shared/normalizeStoredPixelData';

const imageUtils = {
  bilinear,
  replicate,
};

export function postProcessDecodedPixels(
  imageFrame,
  options,
  start,
  decodeConfig
) {
  const shouldShift =
    imageFrame.pixelRepresentation !== undefined &&
    imageFrame.pixelRepresentation === 1;

  const shift =
    shouldShift && imageFrame.bitsStored !== undefined
      ? 32 - imageFrame.bitsStored
      : undefined;

  if (shouldShift && shift !== undefined) {
    for (let i = 0; i < imageFrame.pixelData.length; i++) {
      imageFrame.pixelData[i] = (imageFrame.pixelData[i] << shift) >> shift;
    }
  }

  const { targetBuffer, preScale } = options;
  const params = preScale?.scalingParameters;
  if (preScale?.enabled) _validateScalingParameters(params);
  const fractional = preScale?.enabled && hasNonIntegerScaling(params);
  const scale =
    preScale?.enabled &&
    !(fractional && options.allowFloatRendering === false) &&
    getScalingMode(params) !== 'NONE';

  const { rows, columns, samplesPerPixel = 1 } = imageFrame;
  const target = {
    ...targetBuffer,
    rows: targetBuffer?.rows || rows,
    columns: targetBuffer?.columns || columns,
  };
  // Subsampled colors (4:2:2) and packed bits have fewer values than samples.
  // Such a frame keeps its own size, because no pixel can be copied alone.
  if (
    (target.rows !== rows || target.columns !== columns) &&
    imageFrame.pixelData.length >= rows * columns * samplesPerPixel
  ) {
    scaleImageFrame(imageFrame, target, imageFrame.pixelData.constructor);
  }
  const source = imageFrame.pixelData;
  imageFrame.pixelDataLength = source.length;
  const { min, max } = getMinMax(source);
  const bounds = Float64Array.of(min, max);
  if (scale) applyModalityLUT(bounds, params);
  const lower = Math.min(bounds[0], bounds[1]);
  const upper = Math.max(bounds[0], bounds[1]);
  const requested = pixelArrayTypes[targetBuffer?.type];
  if (targetBuffer?.type && !requested) {
    throw new Error(
      `target array ${targetBuffer.type} is not supported, or doesn't exist.`
    );
  }
  // Both scaled extrema may be integral even when interior samples are
  // fractional. A wider compatible target is safe, a narrower one is not.
  const needsFloat =
    (scale && fractional) ||
    source instanceof Float32Array ||
    source instanceof Float64Array;
  const compatible =
    requested &&
    !(
      isColorImage(imageFrame.photometricInterpretation) &&
      targetBuffer.offset === undefined
    ) &&
    (!needsFloat || requested === Float32Array || requested === Float64Array) &&
    validatePixelDataType(lower, upper, requested);
  const Type = needsFloat
    ? source instanceof Float64Array
      ? Float64Array
      : Float32Array
    : getPixelDataTypeFromMinMax(lower, upper);
  // A streaming volume requests a type wide enough for *any* future frame.
  // Its cache holds each frame separately. Keep a measured CT frame compact
  // when that loses no values, without changing caller-owned buffers.
  const compactFrame =
    compatible &&
    requested === Float32Array &&
    options.additionalDetails?.volumeId &&
    targetBuffer.arrayBuffer == null &&
    targetBuffer.length == null &&
    targetBuffer.offset == null &&
    imageFrame.bitsAllocated === 16 &&
    params?.modality === 'CT' &&
    scale &&
    !needsFloat &&
    validatePixelDataType(lower, upper, Int16Array);
  const pixels = compatible
    ? targetView(
        targetBuffer,
        compactFrame ? Int16Array : requested,
        source.length
      )
    : new Type(source.length);
  if (scale) {
    // A negative slope can map large unsigned stored inputs to small signed
    // results. Read from the original buffer until after the transformation.
    applyModalityLUT(
      pixels,
      params,
      source.buffer === pixels.buffer ? source.slice() : source
    );
    imageFrame.preScale = { ...preScale, scaled: true };
  } else {
    pixels.set(source);
  }

  imageFrame.pixelData = pixels;
  imageFrame.smallestPixelValue = lower === 0 ? 0 : lower;
  imageFrame.largestPixelValue = upper === 0 ? 0 : upper;

  const end = new Date().getTime();
  imageFrame.decodeTimeInMS = end - start;

  return imageFrame;
}

function _validateScalingParameters(scalingParameters) {
  if (!scalingParameters) {
    throw new Error(
      'options.preScale.scalingParameters must be defined if preScale.enabled is true, and scalingParameters cannot be derived from the metadata providers.'
    );
  }
}

function createDestinationImage(
  imageFrame,
  targetBuffer,
  TypedArrayConstructor
) {
  const { samplesPerPixel = 1 } = imageFrame;
  const { rows, columns } = targetBuffer;
  const typedLength = rows * columns * samplesPerPixel;
  const pixelData = new TypedArrayConstructor(typedLength);
  const bytesPerPixel = pixelData.byteLength / typedLength;
  return {
    pixelData,
    rows,
    columns,
    frameInfo: {
      ...imageFrame.frameInfo,
      rows,
      columns,
    },
    imageInfo: {
      ...imageFrame.imageInfo,
      rows,
      columns,
      bytesPerPixel,
    },
  };
}

/** Scales the image frame, updating the frame in place with a new scaled
 * version of it (in place modification)
 */
function scaleImageFrame(imageFrame, targetBuffer, TypedArrayConstructor) {
  const dest = createDestinationImage(
    imageFrame,
    targetBuffer,
    TypedArrayConstructor
  );
  const { scalingType = 'replicate' } = targetBuffer;
  imageUtils[scalingType](imageFrame, dest);
  Object.assign(imageFrame, dest);
  imageFrame.pixelDataLength = imageFrame.pixelData.length;
  return imageFrame;
}

/**
 * Decodes the provided image frame.
 * This is an async function return the result, or you can provide an optional
 * callbackFn that is called with the results.
 */
export async function decodeImageFrame(
  imageFrame,
  transferSyntax,
  pixelData,
  decodeConfig,
  options,
  callbackFn
) {
  const start = new Date().getTime();

  // Apply the configured WASM base path before any codec initializes, so the
  // decoders below resolve their binaries from it.
  //
  // A decodeConfig without wasmBasePath deliberately leaves the current value
  // in place rather than clearing it - that stickiness is load-bearing. Every
  // decoder calls its own initialize()/initLibjpegTurbo() with no arguments
  // from decodeAsync, which passes undefined straight back into this setter; a
  // reset there would wipe the path between here and the codec's first
  // locateFile call, putting back the bare-specifier 404 the option fixes.
  // The value is write-once in effect anyway, since initialize() returns early
  // once its codec is instantiated.
  setWasmBasePathFromConfig(decodeConfig);

  let decodePromise = null;

  let opts;

  // Signedness from the data set, for the JPEG 2000 and HTJ2K decoders. The
  // codestream carries its own sign flag, but Pixel Representation is what
  // decides, so it overrides the codestream when present. When the data set
  // omits it, this stays undefined and the codestream decides, as it did
  // before the data set was consulted. It goes after the frame spread: a frame
  // that has already been decoded carries the codestream's own signed flag,
  // which must not win over the data set.
  const signedFromDataSet =
    imageFrame.pixelRepresentation == null
      ? undefined
      : imageFrame.pixelRepresentation === 1;

  switch (transferSyntax) {
    case '1.2.840.10008.1.2':
    case '1.2.840.10008.1.2.1':
      // Implicit or Explicit VR Little Endian
      decodePromise = decodeLittleEndian(imageFrame, pixelData);
      break;
    case '1.2.840.10008.1.2.2':
      // Explicit VR Big Endian (retired)
      decodePromise = decodeBigEndian(imageFrame, pixelData);
      break;
    case '1.2.840.10008.1.2.1.99':
      // Deflated Explicit VR Little Endian - the whole data set is deflated, so
      // dicomParser has already inflated it by the time a frame reaches here.
      decodePromise = decodeLittleEndian(imageFrame, pixelData);
      break;
    case '1.2.840.10008.1.2.1.98':
      // Encapsulated Uncompressed Explicit VR Little Endian
      decodePromise = decodeEncapsulatedUncompressed(imageFrame, pixelData);
      break;
    case '1.2.840.10008.1.2.8.1':
      // Deflated Image Frame Compression - unlike 1.99 above, each frame is
      // deflated separately, so inflating is per frame and happens here.
      decodePromise = decodeDeflatedFrame(imageFrame, pixelData);
      break;
    case '1.2.840.10008.1.2.5':
      // RLE Lossless
      decodePromise = decodeRLE(imageFrame, pixelData);
      break;
    case '1.2.840.10008.1.2.4.50':
      // JPEG Baseline lossy process 1 (8 bit)
      opts = {
        ...imageFrame,
      };

      decodePromise = decodeJPEGBaseline8Bit(pixelData, opts);
      break;
    case '1.2.840.10008.1.2.4.51':
    // JPEG Baseline lossy process 2 & 4 (12 bit)
    case '1.2.840.10008.1.2.4.53':
    // JPEG Spectral Selection, Non-Hierarchical, processes 6 & 8 (retired)
    case '1.2.840.10008.1.2.4.55':
      // JPEG Full Progression, Non-Hierarchical, processes 10 & 12 (retired).
      // Both are progressive (SOF2) JPEG, which the JavaScript decoder used for
      // process 2 & 4 also reads.
      // opts = {
      //   ...imageFrame,
      // };
      // decodePromise = decodeJPEGBaseline12Bit(pixelData, opts);
      //throw new Error('Currently unsupported: 1.2.840.10008.1.2.4.51');
      decodePromise = decodeJPEGBaseline12Bit(imageFrame, pixelData);
      break;
    case '1.2.840.10008.1.2.4.57':
      // JPEG Lossless, Nonhierarchical (Processes 14)
      decodePromise = decodeJPEGLossless(imageFrame, pixelData);
      break;
    case '1.2.840.10008.1.2.4.70':
      // JPEG Lossless, Nonhierarchical (Processes 14 [Selection 1])
      decodePromise = decodeJPEGLossless(imageFrame, pixelData);
      break;
    case '1.2.840.10008.1.2.4.80':
      // JPEG-LS Lossless Image Compression
      opts = {
        signed: imageFrame.pixelRepresentation === 1, // imageFrame.signed,
        // shouldn't need...
        bytesPerPixel: imageFrame.bitsAllocated <= 8 ? 1 : 2,
        ...imageFrame,
      };

      decodePromise = decodeJPEGLS(pixelData, opts);
      break;
    case '1.2.840.10008.1.2.4.81':
      // JPEG-LS Lossy (Near-Lossless) Image Compression
      opts = {
        signed: imageFrame.pixelRepresentation === 1, // imageFrame.signed,
        // shouldn't need...
        bytesPerPixel: imageFrame.bitsAllocated <= 8 ? 1 : 2,
        ...imageFrame,
      };

      decodePromise = decodeJPEGLS(pixelData, opts);
      break;
    case '1.2.840.10008.1.2.4.90':
      opts = {
        ...imageFrame,
        signed: signedFromDataSet,
      };

      // JPEG 2000 Lossless
      // imageFrame, pixelData, decodeConfig, options
      decodePromise = decodeJPEG2000(pixelData, opts);
      break;
    case '1.2.840.10008.1.2.4.91':
      // JPEG 2000 Lossy
      opts = {
        ...imageFrame,
        signed: signedFromDataSet,
      };

      // JPEG 2000 Lossy
      // imageFrame, pixelData, decodeConfig, options
      decodePromise = decodeJPEG2000(pixelData, opts);
      break;
    case '3.2.840.10008.1.2.4.96':
    case '1.2.840.10008.1.2.4.201':
    case '1.2.840.10008.1.2.4.202':
    case '1.2.840.10008.1.2.4.203':
      // HTJ2K
      opts = {
        ...imageFrame,
        signed: signedFromDataSet,
      };

      decodePromise = decodeHTJ2K(pixelData, opts);
      break;
    case '1.2.840.10008.1.2.4.110':
    case '1.2.840.10008.1.2.4.111':
    case '1.2.840.10008.1.2.4.112':
      // JPEG XL - lossless, JPEG recompression and general. All three read the
      // same way; they differ in what the encoder was allowed to do.
      opts = {
        // JPEG XL carries no signed sample type, so signedness comes from
        // PixelRepresentation rather than from the codestream.
        signed: imageFrame.pixelRepresentation === 1,
        bytesPerPixel: imageFrame.bitsAllocated <= 8 ? 1 : 2,
        ...imageFrame,
      };

      decodePromise = decodeJPEGXL(pixelData, opts);
      break;
    default:
      throw new Error(`no decoder for transfer syntax ${transferSyntax}`);
  }

  /* Don't know if these work...
   // JPEG 2000 Part 2 Multicomponent Image Compression (Lossless Only)
   else if(transferSyntax === "1.2.840.10008.1.2.4.92")
   {
   return decodeJPEG2000(dataSet, frame);
   }
   // JPEG 2000 Part 2 Multicomponent Image Compression
   else if(transferSyntax === "1.2.840.10008.1.2.4.93")
   {
   return decodeJPEG2000(dataSet, frame);
   }
   */

  if (!decodePromise) {
    throw new Error('decodePromise not defined');
  }

  const decodedFrame = await decodePromise;

  normalizeStoredPixelData(decodedFrame, transferSyntax);

  const postProcessed = postProcessDecodedPixels(
    decodedFrame,
    options,
    start,
    decodeConfig
  );

  // Call the callbackFn to agree with older arguments
  callbackFn?.(postProcessed);

  return postProcessed;
}

/**
 * Gives the decoded pixels to the page, which would get a copy of them
 * otherwise. Nothing here uses them again. Shared memory cannot be
 * transferred, and the page has it already.
 */
function handOverPixels(imageFrame) {
  const { buffer } = imageFrame.pixelData;

  return buffer instanceof ArrayBuffer
    ? transfer(imageFrame, [buffer])
    : imageFrame;
}

const obj = {
  async decodeTask({
    imageFrame,
    transferSyntax,
    decodeConfig,
    options,
    pixelData,
    callbackFn,
  }) {
    return handOverPixels(
      await decodeImageFrame(
        imageFrame,
        transferSyntax,
        pixelData,
        decodeConfig,
        options,
        callbackFn
      )
    );
  },
};

const workerEndpoint =
  typeof self !== 'undefined' &&
  typeof self.addEventListener === 'function' &&
  typeof self.postMessage === 'function' &&
  typeof self.document === 'undefined'
    ? self
    : undefined;

if (workerEndpoint) {
  expose(obj, workerEndpoint);
}
