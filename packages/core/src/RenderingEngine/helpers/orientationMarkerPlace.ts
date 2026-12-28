import type { vtkOrientationMarkerWidget } from '@kitware/vtk.js/Interaction/Widgets/OrientationMarkerWidget';
import type vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import type vtkRenderWindowInteractor from '@kitware/vtk.js/Rendering/Core/RenderWindowInteractor';
import type { ViewportWidget } from '../Viewports/Volume3D/VolumeViewport3DTypes';

/**
 * The orientation marker covers a corner of its viewport, in fractions of the
 * canvas that all viewports of a context share. This canvas gets another size when
 * a larger viewport opens or closes, and vtk.js does not place the marker again.
 */

/** The layout in which each marker was placed. */
const layouts = new WeakMap<object, string>();

/** The widget, if it is a marker of vtk.js that draws and knows its viewport. */
function liveMarker(
  widget: ViewportWidget
): vtkOrientationMarkerWidget | undefined {
  const marker = widget as vtkOrientationMarkerWidget;

  // A deleted object of vtk.js answers no other question.
  return !marker?.isDeleted?.() &&
    marker?.isA?.('vtkOrientationMarkerWidget') &&
    marker.getEnabled() &&
    marker.getParentRenderer() &&
    marker.getInteractor()?.getView?.()
    ? marker
    : undefined;
}

/** The size of the shared canvas, and the part of it that the viewport covers. */
const layoutOf = (marker: vtkOrientationMarkerWidget) =>
  [
    ...marker.getInteractor().getView().getSize(),
    ...marker.getParentRenderer().getViewport(),
  ].join();

/** A marker covers the whole canvas until it is placed for the first time. */
const isPlaced = (marker: vtkOrientationMarkerWidget) =>
  [...marker.getRenderer().getViewport()].join() !== '0,0,1,1';

/** Notes the layout in which a marker joins its viewport. */
export function noteMarkerLayout(widget: ViewportWidget): void {
  const marker = liveMarker(widget);

  if (marker && isPlaced(marker)) {
    layouts.set(marker, layoutOf(marker));
  }
}

/**
 * Puts a marker into its corner again when the canvas or its viewport has another
 * size than at the last draw. An application can place it itself, and this place
 * stays as long as the sizes do.
 *
 * The marker asks its renderer and its interactor for the sizes, so both have to
 * be those of this draw.
 */
export function placeMarker(
  widget: ViewportWidget,
  viewportRenderer: vtkRenderer,
  interactor: vtkRenderWindowInteractor
): void {
  const marker = liveMarker(widget);

  if (
    marker?.getParentRenderer() !== viewportRenderer ||
    marker.getInteractor() !== interactor
  ) {
    return;
  }

  const layout = layoutOf(marker);
  const before = layouts.get(marker);

  if (before === undefined ? !isPlaced(marker) : before !== layout) {
    const place = marker.computeViewport();

    if (place) {
      marker.getRenderer().setViewport(...place);
    }
  }

  layouts.set(marker, layout);
}
