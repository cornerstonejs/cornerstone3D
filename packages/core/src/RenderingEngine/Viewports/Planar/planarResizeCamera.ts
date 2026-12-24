import type { ResolvedPlanarViewportView } from './PlanarViewResolver';
import { normalizePlanarScaleMode } from './planarCameraScale';
import type { PlanarViewState } from './PlanarViewportTypes';

/**
 * The view state that keeps the camera of a view through a change of the size
 * of the canvas,
 * as the legacy stack and volume viewports kept theirs: the parallel scale
 * and the focal point stay. Across a change of the width the image keeps
 * its size in pixels and its distance from the centre; across a change of
 * the height it scales with the canvas. The zoom and the pan read after it
 * are against the fit of the new size, as on 5.x. A view with a display
 * area, or with a scale mode other than `fit`, fits the new size as before,
 * as the legacy viewports applied the display area again.
 *
 * @param viewState - The view state before the resize.
 * @param previousView - The view resolved at the size before the resize.
 * @param getNextView - Gives the view resolved at the size now.
 * @returns The view state to set, or undefined when it stays as it is.
 */
export function getPlanarViewStateKeptThroughResize(
  viewState: PlanarViewState,
  previousView: ResolvedPlanarViewportView | undefined,
  getNextView: () => ResolvedPlanarViewportView | undefined
): PlanarViewState | undefined {
  if (
    !previousView ||
    viewState.displayArea ||
    normalizePlanarScaleMode(viewState.scaleMode) !== 'fit'
  ) {
    return;
  }

  const nextView = getNextView();

  if (!nextView) {
    return;
  }

  const previousHeight = previousView.state.canvasHeight;
  const nextHeight = nextView.state.canvasHeight;

  if (
    previousView.state.canvasWidth === nextView.state.canvasWidth &&
    previousHeight === nextHeight
  ) {
    return;
  }

  const previousParallelScale = previousView.toICamera().parallelScale;
  const nextParallelScale = nextView.toICamera().parallelScale;

  if (
    !(previousParallelScale > 0) ||
    !(nextParallelScale > 0) ||
    !(previousHeight > 0) ||
    !(nextHeight > 0)
  ) {
    return;
  }

  const scaleRatio = nextParallelScale / previousParallelScale;
  const panRatio = nextHeight / previousHeight;
  const [scaleX, scaleY] = nextView.scale;
  const [panX, panY] = previousView.pan;

  return nextView
    .withScale([scaleX * scaleRatio, scaleY * scaleRatio])
    .withPan([panX * panRatio, panY * panRatio]).state.viewState;
}
