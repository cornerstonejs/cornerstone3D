import type { ActorEntry } from '../../../types';
import type CanvasActor from '../../CanvasActor';
import { resetCanvasLabelmapComposition } from '../../CanvasActor/canvasLabelmapLayer';
import getDevicePixelSize from '../../helpers/getDevicePixelSize';
import type VideoResolvedView from './VideoResolvedView';

/**
 * The canvas over the videos of a viewport, for the images that lie over the
 * video, as the labelmap of the frame on display. A viewport has one for all
 * its videos, and the canvas is made at the first draw with an image.
 *
 * @internal
 */
export default class VideoOverlayLayer {
  private canvas?: HTMLCanvasElement;

  /** @param element - The viewport element, whose size the canvas has. */
  constructor(private readonly element: HTMLDivElement) {}

  /**
   * Draws the overlay actors on the overlay layer, which is cleared first:
   * each visible actor through the transform from the pixels of the video to
   * the pixels of the layer, which the view gives (`worldToCanvas`), as the
   * planar viewport draws a labelmap on its CPU canvas. The layer is made on
   * the first draw with an actor, sized to the element in device pixels by
   * the rule of every canvas of a pane (`getDevicePixelSize`), and kept just
   * above the video element. CSS stretches the layer over the box of the
   * element, so a CSS pixel of the view is `layer.width / box.width` layer
   * pixels across and `layer.height / box.height` down, the box being the
   * `getBoundingClientRect()` of the element. Its context is made with
   * `willReadFrequently`: labelmaps that overlap are composed by reading the
   * layer back on each draw (`composeCanvasLabelmapLayer`), as on the CPU
   * canvas of a planar viewport.
   *
   * @param videoElement - The video that the layer lies over.
   * @param overlayActors - The actors to draw, the lowest first.
   * @param getResolvedView - Gives the view of the video. It is asked only
   * when there is a layer to draw on.
   */
  draw(
    videoElement: HTMLVideoElement,
    overlayActors: readonly ActorEntry[],
    getResolvedView: () => Pick<VideoResolvedView, 'worldToCanvas'> | undefined
  ): void {
    if (!overlayActors.length && !this.canvas) {
      return;
    }

    const layer = this.getCanvas(videoElement);
    const context = layer.getContext('2d', { willReadFrequently: true });
    const devicePixelSize = getDevicePixelSize(this.element);
    const width = Math.max(1, devicePixelSize.width);
    const height = Math.max(1, devicePixelSize.height);

    if (layer.width !== width || layer.height !== height) {
      layer.width = width;
      layer.height = height;
    }

    this.clear();

    const resolvedView = getResolvedView();

    if (!resolvedView || !overlayActors.length) {
      return;
    }

    const box = this.element.getBoundingClientRect();
    const scaleX = width / Math.max(box.width, 1);
    const scaleY = height / Math.max(box.height, 1);
    const origin = resolvedView.worldToCanvas([0, 0, 0]);
    const column = resolvedView.worldToCanvas([1, 0, 0]);
    const row = resolvedView.worldToCanvas([0, 1, 0]);

    context.setTransform(
      (column[0] - origin[0]) * scaleX,
      (column[1] - origin[1]) * scaleY,
      (row[0] - origin[0]) * scaleX,
      (row[1] - origin[1]) * scaleY,
      origin[0] * scaleX,
      origin[1] * scaleY
    );

    for (const { actor } of overlayActors) {
      (actor as CanvasActor).render(undefined as never, context);
    }

    context.setTransform(1, 0, 0, 1, 0, 0);
  }

  /** Takes the images off the screen, at once. */
  clear(): void {
    if (!this.canvas) {
      return;
    }

    const { width, height } = this.canvas;
    const context = this.canvas.getContext('2d', { willReadFrequently: true });

    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width, height);
    resetCanvasLabelmapComposition(this.canvas);
  }

  /** Takes the canvas out of the viewport. */
  remove(): void {
    this.canvas?.remove();
    this.canvas = undefined;
  }

  /**
   * The canvas of the overlay actors, made once, and put just after the video
   * elements: over the videos and under the SVG layer of the tools.
   */
  private getCanvas(videoElement: HTMLVideoElement): HTMLCanvasElement {
    if (!this.canvas) {
      const layer = document.createElement('canvas');

      layer.style.position = 'absolute';
      layer.style.inset = '0';
      layer.style.width = '100%';
      layer.style.height = '100%';
      layer.style.pointerEvents = 'none';
      this.canvas = layer;
    }

    let lastVideo: Element = videoElement;

    while (lastVideo.nextElementSibling instanceof HTMLVideoElement) {
      lastVideo = lastVideo.nextElementSibling;
    }

    if (lastVideo.nextElementSibling !== this.canvas) {
      lastVideo.after(this.canvas);
    }

    return this.canvas;
  }
}
