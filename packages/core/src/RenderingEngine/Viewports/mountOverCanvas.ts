/**
 * Puts the element that draws the data of a viewport, a video or the
 * microscopy viewer, in the layer of its canvas: after the canvas and the
 * elements of the same kind mounted before it, and under the layers that come
 * after them, as the SVG layer of the tools. Without a canvas in a layer the
 * element goes at the end of the viewport element.
 *
 * @param ctx - The viewport element and its canvas.
 * @param mounted - The element to put in the layer.
 * @param selector - Selects the elements of the same kind.
 */
export default function mountOverCanvas(
  ctx: { element: HTMLElement; canvas?: HTMLCanvasElement },
  mounted: HTMLElement,
  selector: string
): void {
  const layer = ctx.canvas?.parentElement;

  if (!layer) {
    ctx.element.appendChild(mounted);
    return;
  }

  let before = ctx.canvas.nextElementSibling;

  while (before?.matches(selector)) {
    before = before.nextElementSibling;
  }

  layer.insertBefore(mounted, before);
}
