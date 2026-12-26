import type { ByteArray } from 'dicom-parser';
import getMinMax from '../shared/getMinMax';
import type {
  DICOMLoaderImageOptions,
  DICOMLoaderIImage,
  LoaderDecodeOptions,
} from '../types';
import type { Types } from '@cornerstonejs/core';
import {
  canRenderFloatTextures,
  Enums,
  metaData,
  utilities,
} from '@cornerstonejs/core';
import { logging } from '@cornerstonejs/metadata';
import convertColorSpace from './convertColorSpace';
import isColorConversionRequired from './isColorConversionRequired';
import decodeImageFrame from './decodeImageFrame';
import getImageFrame from './getImageFrame';
import getScalingParameters from './getScalingParameters';
import { getOptions } from './internal/options';
import isColorImageFn from '../shared/isColorImage';
import removeAFromRGBA from './removeAFromRGBA';
import isModalityLUTForDisplay from './isModalityLutForDisplay';
import applyModalityLUTSequence from './applyModalityLUTSequence';
import normalizeVOILUTSequence from './normalizeVOILUTSequence';
import setPixelDataType from './setPixelDataType';
import {
  pixelArrayTypes,
  targetView,
} from '../shared/getPixelDataTypeFromMinMax';
import { fetchPaletteData } from './colorSpaceConverters/fetchPaletteData';

const log = logging.loaderLog.getLogger('createImage');

/**
 * The canvas that `getCanvas` of an image drew last. The CPU path asks for it
 * twice for each draw. Only one is kept, so that the cached images hold no
 * canvases, and `owner` stands for the image without keeping its pixels.
 */
let lastDrawn: { owner: symbol; canvas: HTMLCanvasElement };

/** Draws the colors of an image, RGB or RGBA, on a canvas of its size. */
function drawColorImage(image: DICOMLoaderIImage): HTMLCanvasElement {
  const { columns: width, rows: height } = image;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext('2d');
  const imageData = context.createImageData(width, height);
  const { data } = imageData;
  const pixels = image.getPixelData();

  if (pixels.length === data.length) {
    data.set(pixels);
  } else if (pixels.length === width * height * 3) {
    for (let source = 0, target = 0; source < pixels.length; target += 4) {
      data[target] = pixels[source++];
      data[target + 1] = pixels[source++];
      data[target + 2] = pixels[source++];
      data[target + 3] = 255;
    }
  }

  context.putImageData(imageData, 0, 0);

  return canvas;
}

/**
 * Decodes a frame. The browser decodes a color JPEG on a canvas and gives RGBA
 * pixels: the canvas is freed here, because the image lives as long as it is
 * cached.
 */
async function decodeFrame(
  imageFrame: Types.IImageFrame,
  transferSyntax: string,
  pixelData: ByteArray,
  options: DICOMLoaderImageOptions,
  decodeConfig: LoaderDecodeOptions
): Promise<Types.IImageFrame> {
  const canvas = document.createElement('canvas');

  try {
    return await decodeImageFrame(
      imageFrame,
      transferSyntax,
      pixelData,
      canvas,
      options,
      decodeConfig
    );
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function createImage(
  imageId: string,
  pixelData: ByteArray,
  transferSyntax: string,
  options: DICOMLoaderImageOptions = {}
): Promise<DICOMLoaderIImage | Types.IImageFrame> {
  // whether to use RGBA for color images, default true as cs-legacy uses RGBA
  // but we don't need RGBA in cs3d, and it's faster, and memory-efficient
  // in cs3d
  const useRGBA = options.useRGBA;

  const imageOptions: DICOMLoaderImageOptions = { ...options };

  if (!pixelData?.length) {
    return Promise.reject(new Error('The pixel data is missing'));
  }

  const { MetadataModules } = Enums;
  const imageFrame = getImageFrame(imageId);
  imageFrame.decodeLevel = imageOptions.decodeLevel;

  const isColorImage = isColorImageFn(imageFrame.photometricInterpretation);

  // always preScale the pixel array unless it is asked not to, or unless the
  // image is not monochrome: the Modality LUT only applies to grayscale images
  // (DICOM PS3.3 C.11.2.1.2.2).
  const preScaleRequested = imageOptions.preScale?.enabled ?? true;

  imageOptions.preScale = {
    enabled: preScaleRequested && !isColorImage,
  };

  imageOptions.allowFloatRendering = canRenderFloatTextures();

  let redData, greenData, blueData;
  // Capture palette descriptors before decode (worker may not return them).
  const paletteDescriptors =
    imageFrame.photometricInterpretation === 'PALETTE COLOR'
      ? {
          red: imageFrame.redPaletteColorLookupTableDescriptor,
          green: imageFrame.greenPaletteColorLookupTableDescriptor,
          blue: imageFrame.bluePaletteColorLookupTableDescriptor,
        }
      : null;
  // For PALETTE COLOR images, ensure palette bulkdata is loaded before decoding
  if (imageFrame.photometricInterpretation === 'PALETTE COLOR') {
    [redData, greenData, blueData] = await Promise.all([
      fetchPaletteData(imageFrame, 'red', null),
      fetchPaletteData(imageFrame, 'green', null),
      fetchPaletteData(imageFrame, 'blue', null),
    ]);
  }

  // Get the scaling parameters from the metadata
  if (imageOptions.preScale.enabled) {
    const scalingParameters = getScalingParameters(metaData, imageId);

    if (scalingParameters) {
      imageOptions.preScale = {
        ...imageOptions.preScale,
        scalingParameters: scalingParameters as Types.ScalingParameters,
      };
    } else {
      // Identity transform (slope 1, intercept 0) or no LUT: treat as non-prescaled so worker does not use scalingParameters.
      imageOptions.preScale.enabled = false;
    }
  }

  // `setOptions` publishes the loader option system-wide, so the two agree;
  // reading the system value as the fallback also picks up a directory set
  // through `utilities.setWasmBasePath` alone.
  const { decodeConfig, wasmBasePath = utilities.getWasmBasePath() } =
    getOptions();
  // Forward the WASM base path to the worker, where the decoders resolve their
  // binaries. The loader-level option wins over one set in decodeConfig.
  const taskDecodeConfig =
    wasmBasePath === undefined
      ? decodeConfig
      : { ...decodeConfig, wasmBasePath };

  // Remove any property of the `imageFrame` that cannot be transferred to the worker,
  // such as promises and functions.
  // This is necessary because the `imageFrame` object is passed to the worker.
  // A promise is known by its `then`: zone.js, which Angular uses, replaces the
  // global Promise, and a native promise is no instance of that one.
  Object.keys(imageFrame).forEach((key) => {
    if (
      typeof imageFrame[key] === 'function' ||
      typeof imageFrame[key]?.then === 'function'
    ) {
      delete imageFrame[key];
    }
  });

  const decodePromise = decodeFrame(
    imageFrame,
    transferSyntax,
    pixelData,
    imageOptions,
    taskDecodeConfig
  );

  return new Promise<DICOMLoaderIImage | Types.IImageFrame>(
    (resolve, reject) => {
      // eslint-disable-next-line complexity
      decodePromise
        .then(function (imageFrame: Types.IImageFrame) {
          // The browser gave the pixels of a color JPEG to this frame alone, as
          // bytes, so they need no copy of another type.
          const isDecodedByBrowser = !!imageFrame.imageData;
          delete imageFrame.imageData;

          const target = imageOptions.targetBuffer;
          const requested = pixelArrayTypes[target?.type];
          const modalityLutModule =
            metaData.get(MetadataModules.MODALITY_LUT, imageId) || {};
          const sopCommonModule: Types.SopCommonModuleMetadata =
            metaData.get(MetadataModules.SOP_COMMON, imageId) || {};
          // Modality LUT, skipped for non-monochrome images for the same
          // reason as the rescale slope and intercept below.
          const modalityLUT =
            !isColorImage &&
            isModalityLUTForDisplay(sopCommonModule.sopClassUID)
              ? modalityLutModule.modalityLUTSequence?.[0]
              : undefined;
          const appliesModalityLUT =
            preScaleRequested &&
            modalityLUT?.lut?.length > 0 &&
            !imageFrame.preScale?.scaled;

          if (appliesModalityLUT) {
            applyModalityLUTSequence(imageFrame, modalityLUT, target?.type);
          }

          // The worker can reject a requested buffer if it cannot hold the
          // transformed pixels. Never narrow its result again on the main thread.
          if (
            !isColorImage &&
            requested &&
            imageFrame.pixelData instanceof requested
          ) {
            if (target.arrayBuffer) {
              const out = targetView(
                target,
                requested,
                imageFrame.pixelData.length
              );
              // ArrayBuffer is copied across a worker boundary. Copy the result
              // back into the caller's view. SharedArrayBuffer already has it,
              // but not the values of a modality LUT.
              if (
                target.arrayBuffer instanceof ArrayBuffer ||
                appliesModalityLUT
              )
                out.set(imageFrame.pixelData);
              imageFrame.pixelData = out;
            }
          } else if (
            !ArrayBuffer.isView(imageFrame.pixelData) ||
            (isColorImage && !isDecodedByBrowser)
          ) {
            setPixelDataType(imageFrame);
          }

          const imagePlaneModule: Types.ImagePlaneModuleMetadata =
            metaData.get(MetadataModules.IMAGE_PLANE, imageId) || {};
          const voiLutModule =
            metaData.get(MetadataModules.VOI_LUT, imageId) || {};
          const calibrationModule =
            metaData.get(MetadataModules.CALIBRATION, imageId) || {};
          const { rows, columns } = imageFrame;

          // For PALETTE COLOR images, assign palette bulkdata after decoding
          // to avoid copying unnecessary memory to/from the worker.
          // Defensive normalization: NATURAL has e.g. [ArrayBuffer(512)]; the chain
          // may pass that through or expose Uint8Array(512). Reinterpret as
          // Uint16Array(256) when descriptor says 16-bit LUT.
          if (
            imageFrame.photometricInterpretation === 'PALETTE COLOR' &&
            paletteDescriptors
          ) {
            const normalizeLutIfBytes = (
              data:
                | ArrayBufferView
                | ArrayBuffer
                | (ArrayBuffer | ArrayBufferView)[]
                | null
                | undefined,
              descriptor: number[] | undefined
            ): ArrayBufferView | null | undefined => {
              if (data == null || !descriptor || descriptor.length < 3)
                return data as ArrayBufferView | null | undefined;
              const tableLen = descriptor[0];
              const bits = descriptor[2];
              if (bits !== 16 || tableLen <= 0)
                return data as ArrayBufferView | null | undefined;
              const expectedBytes = tableLen * 2;
              let view: ArrayBufferView | null = null;
              if (Array.isArray(data) && data.length > 0) {
                const first = data[0];
                if (first instanceof ArrayBuffer) {
                  view = new Uint8Array(first);
                } else if (ArrayBuffer.isView(first)) {
                  view = first;
                }
              } else if (data instanceof ArrayBuffer) {
                view = new Uint8Array(data);
              } else if (ArrayBuffer.isView(data)) {
                view = data;
              }
              if (view && view.byteLength === expectedBytes) {
                return new Uint16Array(view.buffer, view.byteOffset, tableLen);
              }
              return data as ArrayBufferView | null | undefined;
            };
            imageFrame.redPaletteColorLookupTableData = normalizeLutIfBytes(
              redData,
              paletteDescriptors.red
            ) as typeof redData;
            imageFrame.greenPaletteColorLookupTableData = normalizeLutIfBytes(
              greenData,
              paletteDescriptors.green
            ) as typeof greenData;
            imageFrame.bluePaletteColorLookupTableData = normalizeLutIfBytes(
              blueData,
              paletteDescriptors.blue
            ) as typeof blueData;
          } else if (imageFrame.photometricInterpretation === 'PALETTE COLOR') {
            imageFrame.redPaletteColorLookupTableData = redData;
            imageFrame.greenPaletteColorLookupTableData = greenData;
            imageFrame.bluePaletteColorLookupTableData = blueData;
          }

          if (isColorImage) {
            if (isColorConversionRequired(imageFrame)) {
              // Not the samples per pixel of the frame: a palette color image
              // has one.
              const colors = new Uint8ClampedArray(
                (useRGBA ? 4 : 3) * imageFrame.columns * imageFrame.rows
              );
              // Debug PALETTE COLOR: log descriptor, relative lengths, and first LUT entries before conversion
              if (imageFrame.photometricInterpretation === 'PALETTE COLOR') {
                const pd = imageFrame.pixelData;
                const len = pd?.length ?? 0;
                const sliceSize = Math.min(40, len);
                const r = imageFrame.redPaletteColorLookupTableData;
                const g = imageFrame.greenPaletteColorLookupTableData;
                const b = imageFrame.bluePaletteColorLookupTableData;
                const desc = imageFrame.redPaletteColorLookupTableDescriptor;
                const lutLen = (x: unknown) =>
                  x != null &&
                  typeof (x as { length?: number }).length === 'number'
                    ? (x as { length: number }).length
                    : null;
                const lutByteLen = (x: unknown) => {
                  if (x == null) return null;
                  if (x instanceof ArrayBuffer) return x.byteLength;
                  if (ArrayBuffer.isView(x))
                    return (x as ArrayBufferView).byteLength;
                  return null;
                };
                const first10 = (x: unknown) =>
                  x != null &&
                  typeof (x as { length?: number }).length === 'number'
                    ? Array.from(x as ArrayLike<number>).slice(0, 10)
                    : null;
                log.info(
                  '[createImage] PALETTE COLOR before convertColorSpace',
                  {
                    imageId,
                    descriptor: desc,
                    pixelDataLength: len,
                    pixelDataSlice:
                      sliceSize > 0 && pd
                        ? Array.from(
                            { length: sliceSize },
                            (_, i) => (pd as ArrayLike<number>)[i]
                          )
                        : [],
                    redLUT: {
                      length: lutLen(r),
                      byteLength: lutByteLen(r),
                      first10: first10(r),
                    },
                    greenLUT: {
                      length: lutLen(g),
                      byteLength: lutByteLen(g),
                      first10: first10(g),
                    },
                    blueLUT: {
                      length: lutLen(b),
                      byteLength: lutByteLen(b),
                      first10: first10(b),
                    },
                  }
                );
              }
              convertColorSpace(imageFrame, colors, useRGBA);
              imageFrame.pixelData = colors;
              imageFrame.pixelDataLength = colors.length;
            } else if (
              !useRGBA &&
              imageFrame.pixelDataLength === 4 * rows * columns
            ) {
              // This case is the case where we need RGB (that is !useRGBA), and
              // we have RGBA (that is 4 values per pixel, not 3).  For this case,
              // remove the A value.
              // Note: rendering libraries like vtk expect Uint8Array for RGB images
              // otherwise they will convert them to Float32Array which might be slow
              const colorBuffer = new Uint8Array(
                (imageFrame.pixelData.length / 4) * 3
              );

              // remove the A from the RGBA of the imageFrame
              imageFrame.pixelData = removeAFromRGBA(
                imageFrame.pixelData,
                colorBuffer
              );

              imageFrame.pixelDataLength = imageFrame.pixelData.length;
            }
            // else {
            // No need to do any conversion - already RGB
            // Consider RGB to RGBA conversion?

            /** @todo check as any */
            // calculate smallest and largest PixelValue of the converted pixelData
            const minMax = getMinMax(imageFrame.pixelData);

            imageFrame.smallestPixelValue = minMax.min;
            imageFrame.largestPixelValue = minMax.max;
          }

          // The decoded colors decide the layout, not the request: RGB pixels
          // that need no conversion stay RGB when RGBA is asked for.
          const isRGBA =
            isColorImage && imageFrame.pixelData.length === 4 * rows * columns;
          let numberOfComponents = imageFrame.samplesPerPixel;
          if (isColorImage) {
            numberOfComponents = isRGBA ? 4 : 3;
          }

          const voxelManager = utilities.VoxelManager.createImageVoxelManager({
            scalarData: imageFrame.pixelData,
            width: imageFrame.columns,
            height: imageFrame.rows,
            numberOfComponents: numberOfComponents,
          });

          // The rescale slope/intercept, the VOI descriptors and the LUT
          // sequences only apply to monochrome images (DICOM PS3.3 C.11.2.1.2.2),
          // so color images get the identity modality transform and no VOI at
          // all. StackViewport derives its initial VOI range from these, and a
          // grayscale window would land nowhere near the [0, 255] range of the
          // color samples.
          let intercept = 0;
          let slope = 1;
          let windowCenter;
          let windowWidth;
          let voiLUTFunction;

          if (!isColorImage) {
            if (!appliesModalityLUT) {
              intercept = modalityLutModule.rescaleIntercept || 0;
              slope = modalityLutModule.rescaleSlope || 1;
            }
            windowCenter = utilities.asArrayFirst(voiLutModule.windowCenter);
            windowWidth = utilities.asArrayFirst(voiLutModule.windowWidth);
            // VOI LUT Function (0028,1056) reaches us as a string from
            // dicom-parser, as a single element array from DICOMweb JSON, and
            // occasionally under the older `voiLutFunction` spelling. Indexing a
            // string yields its first *character*, which is what turned "SIGMOID"
            // into "S" and made rendering throw "Invalid VOI LUT function"
            // (cornerstone3D#2844), so normalize all the shapes here. An unknown
            // value stays as given, so that the fidelity check can report it.
            const rawVOILUTFunction =
              voiLutModule.voiLUTFunction ?? voiLutModule.voiLutFunction;
            voiLUTFunction =
              utilities.normalizeVOILUTFunction(rawVOILUTFunction) ??
              utilities.asArrayFirst(rawVOILUTFunction);
          }

          const image: DICOMLoaderIImage = {
            imageId,
            dataType: imageFrame.pixelData.constructor
              .name as Types.PixelDataTypedArrayString,
            color: isColorImage,
            calibration: calibrationModule,
            columnPixelSpacing: imagePlaneModule.columnPixelSpacing,
            columns: imageFrame.columns,
            height: imageFrame.rows,
            preScale: imageFrame.preScale,
            intercept,
            slope,
            invert: imageFrame.photometricInterpretation === 'MONOCHROME1',
            minPixelValue: imageFrame.smallestPixelValue,
            maxPixelValue: imageFrame.largestPixelValue,
            rowPixelSpacing: imagePlaneModule.rowPixelSpacing,
            rows: imageFrame.rows,
            sizeInBytes: imageFrame.pixelData.byteLength,
            width: imageFrame.columns,
            // use the first value for rendering, if other values
            // are needed later, it can be grabbed again from the voiLUtModule
            windowCenter,
            windowWidth,
            voiLUTFunction,
            decodeTimeInMS: imageFrame.decodeTimeInMS,
            floatPixelData: undefined,
            imageFrame,
            voxelManager,
            rgba: isRGBA,
            getPixelData: () => imageFrame.pixelData,
            getCanvas: undefined,
            numberOfComponents: numberOfComponents,
          };

          if (image.color) {
            // The CPU rendering path draws a color image without a window
            // through the canvas API, which needs RGBA pixels on a canvas.
            const owner = Symbol(imageId);

            image.getCanvas = () => {
              if (lastDrawn?.owner !== owner) {
                lastDrawn = { owner, canvas: drawColorImage(image) };
              }

              return lastDrawn.canvas;
            };
          }

          // Only a table that is not in the pixels yet.
          if (modalityLUT && !appliesModalityLUT) {
            image.modalityLUT = modalityLUT;
            // Tells the cache that the caller asked for the stored values.
            image.preScale ??= { enabled: false };
          }

          // VOI LUT Sequence (0028,3010), also skipped for non-monochrome images.
          // Providers hand this back in several shapes (already parsed,
          // naturalized dcmjs, or raw DICOMweb JSON), so normalize before handing
          // it to the renderers.
          let voiLUT;

          if (!isColorImage) {
            voiLUT = normalizeVOILUTSequence(
              voiLutModule.voiLUTSequence ?? voiLutModule.VOILUTSequence,
              imageFrame.pixelRepresentation
            );
          }

          if (voiLUT) {
            image.voiLUT = voiLUT;
          }

          if (image.color) {
            // Note that by the DICOM definition, the window width and center are
            // 256/128 for an identity transform.
            image.windowWidth = 256;
            image.windowCenter = 128;
          }

          // set the ww/wc to cover the dynamic range of the image if no values are supplied
          if (
            image.windowCenter === undefined ||
            image.windowWidth === undefined
          ) {
            const windowLevel = utilities.windowLevel.toWindowLevel(
              image.imageFrame.smallestPixelValue,
              image.imageFrame.largestPixelValue
            );

            image.windowWidth = windowLevel.windowWidth;
            image.windowCenter = windowLevel.windowCenter;
          }
          resolve(image);
        })
        .catch(reject);
    }
  );
}

export default createImage;
