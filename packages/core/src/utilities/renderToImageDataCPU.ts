import { utilities as metadataUtilities } from '@cornerstonejs/metadata';
import type {
  IImage,
  AppearanceColormap,
  CPUFallbackColormap,
  CPUFallbackEnabledElement,
  CPUFallbackViewport,
  CPUFallbackViewportDisplayedArea,
} from '../types';

import getDefaultViewport from '../RenderingEngine/helpers/cpuFallback/rendering/getDefaultViewport';
import { fillGrayscaleImageData } from '../RenderingEngine/helpers/cpuFallback/rendering/renderGrayscaleImage';
import { fillColorImageData } from '../RenderingEngine/helpers/cpuFallback/rendering/renderColorImage';
import {
  fillPseudoColorImageData,
  resolveColormap,
} from '../RenderingEngine/helpers/cpuFallback/rendering/renderPseudoColorImage';
import markImagePreScaled from './markImagePreScaled';

export interface RenderToImageDataCPUOptions {
  /**
   * The modality, for example 'PT' for the pre-scaled PET window. The order of
   * precedence: options.modality, then options.viewport.modality, then
   * image.preScale.scalingParameters.modality. The function does not read the
   * metadata provider.
   */
  modality?: string;
  /**
   * Values that replace the default viewport, for example voi, invert or
   * colormap. A key with the value undefined keeps the default. A partial voi
   * merges into the default voi, so
   * { voiLUTFunction: VOILUTFunctionType.SAMPLED_SIGMOID } keeps the window of
   * the image.
   */
  viewport?: Partial<
    Omit<CPUFallbackViewport, 'colormap' | 'voi' | 'displayedArea'>
  > & {
    voi?: Partial<CPUFallbackViewport['voi']>;
    /** The source region. The function reads only tlhc and brhc. */
    displayedArea?: Pick<CPUFallbackViewportDisplayedArea, 'tlhc' | 'brhc'>;
    /**
     * A colormap name such as 'hsv', a colormap object, or a CPU colormap.
     * null gives no colormap.
     */
    colormap?: string | AppearanceColormap | CPUFallbackColormap | null;
  };
}

export interface RenderToImageDataCPUResult {
  /** RGBA values, 4 bytes for each pixel, row by row. */
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/**
 * Renders a cornerstone image to RGBA pixel values with the CPU, with no
 * canvas and no DOM. The function uses the same display pipeline as
 * renderToCanvasCPU: modality LUT, VOI (window, VOI LUT sequence, sigmoid),
 * invert, color and colormap. It does not apply the display
 * transform (zoom, pan, rotation, flip).
 *
 * The result has the size of viewport.displayedArea, which is the whole image
 * by default. Set displayedArea to get a source region: tlhc and brhc are the
 * first and the last pixel of the region, 1-based and inclusive, as in the
 * canvas path. The result has one pixel for each image pixel of the region;
 * a region pixel outside the image is opaque black. Scale the result, if
 * necessary, after the call. The function does not limit the region size, so
 * a caller that takes the region from a request must limit it.
 *
 * The result is the same as the canvas of renderToCanvasCPU at the image size,
 * with these differences:
 * - Each pixel is drawn onto a black background, so the alpha is always 255.
 *   For a pixel with an alpha below 255 (a colormap or an RGBA image), a value
 *   can differ by 1 from the canvas, because a canvas stores premultiplied
 *   alpha.
 * - For an image with only preScale.scaled, renderToCanvasCPU applies the
 *   rescale again, and this function does not (see image.isPreScaled below).
 * - The function does not correct non-square pixel spacing. Scale the result
 *   with image.columnPixelSpacing and image.rowPixelSpacing, if necessary.
 * - With no modality option, the function uses
 *   image.preScale.scalingParameters.modality, so a pre-scaled PT image gets
 *   the PET window. renderToCanvasCPU needs the modality argument.
 *
 * A custom image.render function is not used.
 *
 * Known limit, the same as renderToCanvasCPU: a pre-scaled non-PT image with
 * fractional pixel values (for example a Float32Array with 0.5) renders the
 * fractional pixels black, because the LUT has integer indices.
 *
 * As the viewports and loadImageToCanvas do, the function sets
 * image.isPreScaled from image.preScale.scaled. It also caches the LUT in
 * image.cachedLut, writes image.stats, and sets a passed CPU colormap object
 * to 256 colors. It does not change the other objects of options.
 *
 * @param image - Cornerstone image object, with its pixel data loaded
 * @param options - The modality and the viewport values to use
 * @returns The RGBA pixel values, and the size of the displayed area (the
 * whole image by default)
 * @throws Error when displayedArea has no tlhc or brhc, is empty, or is not on
 * whole pixels.
 * @throws Error when viewport.colormap is a name with no CPU colormap,
 * including a grayscale name such as 'Grayscale' or 'gray'. For grayscale,
 * give no colormap, or null. renderToCanvasCPU has the same error.
 * @throws TypeError when the image has no window and is a color image, has a
 * VOI LUT, or is a PT image with a colormap that is not pre-scaled.
 * renderToCanvasCPU has the same error.
 */
export default function renderToImageDataCPU(
  image: IImage,
  options: RenderToImageDataCPUOptions = {}
): RenderToImageDataCPUResult {
  const { width, height } = image;
  const overrides = metadataUtilities.definedAttributesOf(options.viewport);
  // Before the image changes, so that a region that is not valid throws first.
  const region = getRegion(width, height, overrides.displayedArea);
  markImagePreScaled(image, true);
  const modality =
    options.modality ??
    overrides.modality ??
    image.preScale?.scalingParameters?.modality;
  const defaults = getDefaultViewport(
    { width, height } as HTMLCanvasElement,
    image,
    modality
  );
  const viewport = {
    ...defaults,
    ...overrides,
    modality,
    // A new object, because computeAutoVoi writes the automatic window into voi.
    voi: overrides.voi
      ? {
          ...defaults.voi,
          ...metadataUtilities.definedAttributesOf(overrides.voi),
        }
      : defaults.voi,
  } as CPUFallbackViewport;
  const enabledElement: CPUFallbackEnabledElement = {
    viewport,
    image,
    renderingTools: {},
    options: {},
  };

  // White, as initializeRenderCanvas fills the render canvas.
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  if (viewport.colormap) {
    const colormap = resolveColormap(enabledElement);
    fillPseudoColorImageData(enabledElement, colormap, true, data);
  } else if (image.color) {
    fillColorImageData(image, viewport, data);
  } else {
    fillGrayscaleImageData(image, viewport, true, data);
  }

  // Draw onto black, as the canvas renderers do.
  for (let i = 3; i < data.length; i += 4) {
    const alpha = data[i];
    if (alpha !== 255) {
      data[i - 3] = (data[i - 3] * alpha) / 255;
      data[i - 2] = (data[i - 2] * alpha) / 255;
      data[i - 1] = (data[i - 1] * alpha) / 255;
      data[i] = 255;
    }
  }

  return region
    ? cropToRegion(data, width, height, region)
    : { data, width, height };
}

type Region = { sx: number; sy: number; outWidth: number; outHeight: number };

/** Gets the 0-based source region of displayedArea, or undefined for the whole image. */
function getRegion(
  width: number,
  height: number,
  area: Pick<CPUFallbackViewportDisplayedArea, 'tlhc' | 'brhc'> | undefined
): Region | undefined {
  if (!area) {
    return;
  }
  // A missing corner gives NaN, which fails the check below.
  const sx = area.tlhc?.x - 1;
  const sy = area.tlhc?.y - 1;
  const outWidth = area.brhc?.x - sx;
  const outHeight = area.brhc?.y - sy;
  if (sx === 0 && sy === 0 && outWidth === width && outHeight === height) {
    return;
  }
  if (
    !(outWidth > 0 && outHeight > 0) ||
    ![sx, sy, outWidth, outHeight].every(Number.isInteger)
  ) {
    throw new Error(
      'renderToImageDataCPU: displayedArea must be a non-empty region of whole pixels'
    );
  }
  return { sx, sy, outWidth, outHeight };
}

/** Crops the RGBA values to the region, as drawImage does in the canvas path. */
function cropToRegion(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  { sx, sy, outWidth, outHeight }: Region
): RenderToImageDataCPUResult {
  // Opaque black outside the image, as the canvas background.
  const out = new Uint8ClampedArray(outWidth * outHeight * 4);
  for (let i = 3; i < out.length; i += 4) {
    out[i] = 255;
  }
  const x0 = Math.max(0, sx);
  const x1 = Math.min(width, sx + outWidth);
  const y1 = Math.min(height, sy + outHeight);
  for (let y = Math.max(0, sy); x1 > x0 && y < y1; y++) {
    out.set(
      data.subarray((y * width + x0) * 4, (y * width + x1) * 4),
      ((y - sy) * outWidth + x0 - sx) * 4
    );
  }
  return { data: out, width: outWidth, height: outHeight };
}
