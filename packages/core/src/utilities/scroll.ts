import type { ScrollOptions, IViewport } from '../types';
import scrollViewport from '../RenderingEngine/Viewports/viewportScroll';
import getEnabledElement from '../getEnabledElement';
import { readContentMode } from '../internal/viewportContentMode';

/**
 * A viewport that scrolls through the images of a list of image ids: a
 * planar, video or ECG viewport.
 */
type ImageScrollViewport = IViewport & {
  getImageIds(): string[];
  getCurrentImageIdIndex(): number;
  scroll(delta: number, ...args: unknown[]): unknown;
};

/**
 * Scrolls a viewport by `options.delta` steps, with the scroll that
 * `scroll()` of a planar and of a video viewport has (see
 * `scrollViewport`): the same request gives the same position and the same
 * event by either.
 *
 * - `delta` is a number of steps: an image of a stack, a slice of a volume
 *   along the view in any orientation, or the `scrollStep` of a video.
 * - `loop` wraps at both ends instead of stopping there.
 * - `scrollSlabs` makes a step the slab thickness of the source in volume
 *   mode. A stack has no slab: a step stays one image.
 * - `volumeId` names another volume of the viewport whose spacing along the
 *   view gives the step in volume mode.
 * - `debounceLoading` is passed to a registered viewport that scrolls
 *   itself. A planar and a video viewport do not read it.
 *
 * A fast scroll through a stack whose images are not loaded loads the image
 * where the user stops first. An image waits while two before it are on their
 * way, 40 ms at most, and is not loaded when the scroll has gone on by then.
 *
 * A scroll without `loop` that stops at the first or the last position fires
 * SCROLL_OUT_OF_BOUNDS on the element of the viewport and on the
 * eventTarget. An ECG viewport scrolls in time and has no such end. A
 * viewport that has no index to scroll, as a 3D or a whole slide viewport,
 * is left as it is.
 *
 * @returns For a stack, resolves when the image shows, when its load failed, or
 * when a later scroll passed it by, with the ID of that image in each case:
 * `getCurrentImageId()` of the viewport names the image on display. For a volume
 * the ID of the image of the slice, if it shows a single one. Undefined for a
 * viewport that is not planar.
 * @param viewport - The viewport in which to scroll
 * @param options - Options to use for scrolling, including direction, invert, and volumeId
 */
export default function scroll(
  viewport: IViewport,
  options: ScrollOptions
): Promise<string | undefined> {
  const enabledElement = getEnabledElement(viewport.element);

  if (!enabledElement) {
    throw new Error('Scroll::Viewport is not enabled (it might be disabled)');
  }

  if (
    readContentMode(viewport) === 'stack' &&
    (viewport as ImageScrollViewport).getImageIds().length === 0
  ) {
    throw new Error('Scroll::Stack Viewport has no images');
  }

  if (readContentMode(viewport) === 'ecg') {
    (viewport as ImageScrollViewport).scroll(options.delta);
    return Promise.resolve(undefined);
  }

  if (
    typeof (viewport as ImageScrollViewport).getCurrentImageIdIndex !==
      'function' ||
    typeof (viewport as ImageScrollViewport).scroll !== 'function'
  ) {
    return Promise.resolve(undefined);
  }

  return scrollViewport(viewport, options);
}
