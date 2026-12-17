import { vec3 } from 'gl-matrix';

import { EPSILON } from '../RenderingEngine/helpers/getOrCreateCanvas';
import eventTarget from '../eventTarget';
import uuidv4 from './uuidv4';
import { registerTemporaryDisplaySet } from '../RenderingEngine/Viewports/displaySetAccess';
import { ViewportType, Events } from '../enums';
import type {
  IImage,
  IVolume,
  ViewportInputOptions,
  ViewReference,
  Point3,
} from '../types';
import { getRenderingEngine } from '../RenderingEngine/getRenderingEngine';
import TiledRenderingEngine from '../RenderingEngine/TiledRenderingEngine';
import type PlanarViewport from '../RenderingEngine/Viewports/Planar/PlanarViewport';
import isPTPrescaledWithSUV from './isPTPrescaledWithSUV';
import type { CanvasLoadPosition } from './loadImageToCanvas';

/**
 * Renders an cornerstone image to a Canvas. This method will handle creation
 * of a temporary enabledElement, setting the imageId, and rendering the image via
 * a planar viewport, copying the canvas drawing to the given canvas Element, and
 * disabling the created temporary element. SuppressEvents argument is used to
 * prevent events from firing during the render process (e.g. during a series
 * of renders to a thumbnail image).
 *
 * @example
 * ```
 * const canvas = document.getElementById('myCanvas')
 *
 * renderToCanvasGPU(canvas, image)
 * ```
 * @param canvas - Canvas element to render to
 * @param imageOrVolume - The image to render
 * @param modality - [Default = undefined] The modality of the image
 * @returns - A promise that resolves when the image has been rendered with the imageId containing
 *     origin for the bottom/left hand corner in world coordinates of the 0,0 canvas position
 *     rightVector for a position difference of [1,0] of canvas indices as world coordinates
 *     downVector for a position difference of [0,1] of canvas indices as world coordinates
 *
 * That is, for canvas indices `[x,y]` the coordinates in world space is `origin + x*rightVector + y*downVector`
 */
export default async function renderToCanvasGPU(
  canvas: HTMLCanvasElement,
  imageOrVolume: IImage | IVolume,
  modality = undefined,
  renderingEngineId = '_thumbnails',
  viewportOptions: ViewportInputOptions & { viewReference?: ViewReference } = {
    displayArea: { imageArea: [1, 1] },
  }
): Promise<CanvasLoadPosition> {
  if (!canvas || !(canvas instanceof HTMLCanvasElement)) {
    throw new Error('canvas element is required');
  }

  const image =
    'imageId' in imageOrVolume && imageOrVolume.imageId
      ? (imageOrVolume as IImage)
      : undefined;
  const volume = image ? undefined : (imageOrVolume as IVolume);
  // Concurrent requests for the same frame must own distinct viewports.
  const viewportId = 'renderGPUViewport-' + uuidv4();
  const element = document.createElement('div');
  const devicePixelRatio = window.devicePixelRatio || 1;
  const displayArea = viewportOptions.displayArea ?? {
    imageArea: [1, 1] as [number, number],
  };
  const originalWidth = canvas.width;
  const originalHeight = canvas.height;
  // The canvas width/height are set by flooring the CSS size converted
  // into physical pixels, but because these are float values, the conversion
  // isn't exact, and using the exact value sometimes leads to an off by 1
  // in the actual size, so adding EPSILON to the size resolves
  // the problem.
  // Don't touch the canvas size here as what we get out is a canvas at the right size
  element.style.width = `${originalWidth / devicePixelRatio + EPSILON}px`;
  element.style.height = `${originalHeight / devicePixelRatio + EPSILON}px`;
  element.style.visibility = 'hidden';
  element.style.position = 'absolute';

  const engine =
    getRenderingEngine(renderingEngineId) ||
    new TiledRenderingEngine(renderingEngineId);
  let viewport: PlanarViewport | undefined;
  let registration: ReturnType<typeof registerTemporaryDisplaySet> | undefined;
  element.setAttribute('viewport-id-for-remove', viewportId);
  document.body.appendChild(element);
  try {
    engine.enableElement({
      viewportId,
      type: ViewportType.PLANAR,
      element,
      defaultOptions: { ...viewportOptions, displayArea, suppressEvents: true },
    });
    viewport = engine.getViewport<PlanarViewport>(viewportId);
    if (volume) {
      registration = registerTemporaryDisplaySet(viewportId + ':volume', {
        imageIds: volume.imageIds,
        volumeId: volume.volumeId,
      });
      await viewport.setDisplaySets({
        displaySetId: registration.id,
        options: {
          initialImageIdIndex: Math.floor(volume.imageIds.length / 2),
        },
      });
      await viewport.ensureVolume();
    } else {
      await viewport.renderImageObject(image);
    }
    if (viewport.isDestroyed)
      throw new Error('Thumbnail viewport was disabled');
    viewport.resetViewState();
    viewport.setViewState({ displayArea });
    if (viewportOptions.viewReference)
      viewport.setViewReference(viewportOptions.viewReference);
    if (image && modality === 'PT' && !isPTPrescaledWithSUV(image)) {
      viewport.setDisplaySetAppearance({
        voiRange: { lower: image.minPixelValue, upper: image.maxPixelValue },
      });
    }

    await renderOnce(viewport);
    const rendered = viewport.getCanvas();
    const context = canvas.getContext('2d');
    if (!context)
      throw new Error('Cannot draw a thumbnail without a 2D context');
    context.drawImage(
      rendered,
      0,
      0,
      rendered.width,
      rendered.height,
      0,
      0,
      canvas.width,
      canvas.height
    );
    const origin = viewport.canvasToWorld([0, 0]);
    const position = {
      origin,
      topRight: viewport.canvasToWorld([rendered.width / devicePixelRatio, 0]),
      bottomLeft: viewport.canvasToWorld([
        0,
        rendered.height / devicePixelRatio,
      ]),
      thicknessMm: 1,
      rightVector: vec3.sub(
        [0, 0, 0],
        viewport.canvasToWorld([1 / devicePixelRatio, 0]),
        origin
      ) as Point3,
      downVector: vec3.sub(
        [0, 0, 0],
        viewport.canvasToWorld([0, 1 / devicePixelRatio]),
        origin
      ) as Point3,
    };
    // Let the engine finish the draw before disabling and resizing its tile.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    return position;
  } finally {
    try {
      if (!engine.hasBeenDestroyed) {
        const live = engine.getViewport(viewportId);
        if (
          live &&
          (live === viewport || (!viewport && live.element === element))
        )
          engine.disableElement(viewportId);
      }
    } finally {
      registration?.release();
      element.remove();
    }
  }
}

function renderOnce(viewport: PlanarViewport): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const { element, id, renderingEngineId } = viewport;
    const cleanup = () => {
      element.removeEventListener(Events.IMAGE_RENDERED, onDraw);
      eventTarget.removeEventListener(Events.ELEMENT_DISABLED, onError);
      eventTarget.removeEventListener(Events.RENDER_PATH_ERROR, onError);
    };
    function onDraw() {
      cleanup();
      resolve();
    }
    function onError(event: Event) {
      const detail = (event as CustomEvent).detail;
      if (
        detail.viewportId !== id ||
        detail.renderingEngineId !== renderingEngineId
      )
        return;
      cleanup();
      reject(detail.error ?? new Error('Thumbnail viewport was disabled'));
    }
    element.addEventListener(Events.IMAGE_RENDERED, onDraw);
    eventTarget.addEventListener(Events.ELEMENT_DISABLED, onError);
    eventTarget.addEventListener(Events.RENDER_PATH_ERROR, onError);
    try {
      viewport.render();
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}
