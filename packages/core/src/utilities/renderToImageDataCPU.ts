import type {
  IImage,
  CPUFallbackEnabledElement,
  CPUFallbackViewport,
} from '../types';

import getDefaultViewport from '../RenderingEngine/helpers/cpuFallback/rendering/getDefaultViewport';
import { fillGrayscaleImageData } from '../RenderingEngine/helpers/cpuFallback/rendering/renderGrayscaleImage';
import { fillColorImageData } from '../RenderingEngine/helpers/cpuFallback/rendering/renderColorImage';
import {
  fillPseudoColorImageData,
  resolveColormap,
} from '../RenderingEngine/helpers/cpuFallback/rendering/renderPseudoColorImage';

export interface RenderToImageDataCPUOptions {
  /** The modality, for example 'PT' for the pre-scaled PET window. */
  modality?: string;
  /** Values that replace the default viewport, for example voi, invert or colormap. */
  viewport?: Partial<CPUFallbackViewport>;
}

export interface CPUImageData {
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
 * transform (zoom, pan, rotation, flip): the result has the size of the image.
 *
 * The result is the same as the canvas of renderToCanvasCPU at the image size:
 * each pixel is drawn onto a black background, so the alpha is always 255.
 * For a colormap with an alpha below 255, a value can differ by 1 from the
 * canvas, because a canvas stores premultiplied alpha.
 * A custom image.render function is not used.
 *
 * @param image - Cornerstone image object, with its pixel data loaded
 * @param options - The modality and the viewport values to use
 * @returns The RGBA pixel values and the size of the image
 */
export default function renderToImageDataCPU(
  image: IImage,
  options: RenderToImageDataCPUOptions = {}
): CPUImageData {
  const { width, height } = image;
  const viewport: CPUFallbackViewport = {
    ...getDefaultViewport(
      { width, height } as HTMLCanvasElement,
      image,
      options.modality ?? options.viewport?.modality
    ),
    ...options.viewport,
  };
  const enabledElement: CPUFallbackEnabledElement = {
    viewport,
    image,
    renderingTools: {},
    options: {},
  };
  image.stats = image.stats || {};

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

  return { data, width, height };
}
