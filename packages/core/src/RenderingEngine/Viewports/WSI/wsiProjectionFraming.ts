import type { ViewFraming } from '../../../types';
import type { ViewFramingSelector } from '../../../types/IViewport';
import type { ProjectionWriteOptions } from '../ViewportProjectionTypes';
import { getPatchCanvasPan, toWorldPan } from '../viewportWorldPan';
import type { WSIProjectionSnapshot } from './WSIProjectionTypes';
import type { WSIViewState } from './WSIViewportTypes';

const DEFAULT_SELECTOR: Required<
  Pick<ViewFramingSelector, 'rotation' | 'zoom' | 'pan' | 'worldPan'>
> = {
  rotation: true,
  zoom: true,
  pan: true,
  worldPan: true,
};

/**
 * Narrows a framing patch to fields explicitly provided by the caller.
 */
function hasOwn<T extends object, K extends PropertyKey>(
  obj: T,
  key: K
): obj is T & Record<K, unknown> {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * Converts a WSI projection snapshot to the public view-framing shape.
 * The zoom is a factor against the fit of the microscopy viewer, and the pan
 * is in canvas pixels divided by the zoom, as on the other families. The
 * world pan is the same shift in the world units of the slide.
 */
export function getWSIProjectionFraming(
  snapshot: WSIProjectionSnapshot,
  selector: ViewFramingSelector | undefined
): ViewFraming {
  const target: ViewFraming = {};
  const wsiSelector = selector ?? DEFAULT_SELECTOR;

  if (wsiSelector.zoom) {
    target.zoom = snapshot.metrics.zoom;
  }

  if (wsiSelector.rotation) {
    target.rotation = snapshot.metrics.rotation;
  }

  if (wsiSelector.pan) {
    const zoom = snapshot.metrics.zoom ?? 1;
    const pan = snapshot.metrics.canvasPan;

    target.pan = [pan[0] / zoom, pan[1] / zoom];
  }

  const pixelSize = snapshot.resolvedView?.canvasPixelSize;

  if (wsiSelector.worldPan && pixelSize) {
    target.worldPan = toWorldPan(snapshot.metrics.canvasPan, pixelSize);
  }

  return target;
}

/**
 * Converts a WSI view-framing patch back into semantic WSI view state.
 * A new rotation applies first, then the zoom, and the pan then at the new
 * rotation and zoom, on the screen, as on a video viewport. A zoom is a
 * factor against the fit: the map gets the resolution of the fit divided by
 * the zoom, about `options.anchorCanvas` when given. A zoom does nothing
 * when the viewport shows nothing to fit, and a patch without a zoom keeps
 * the resolution of the map. A `worldPan` is taken in place of
 * `pan`: a canvas pixel of the map, measured in the world, grows as the zoom
 * shrinks.
 */
export function withWSIProjectionFraming(
  snapshot: WSIProjectionSnapshot,
  framing: Partial<ViewFraming>,
  options: ProjectionWriteOptions = {}
): WSIViewState {
  const hasZoom = hasOwn(framing, 'zoom');
  const hasRotation = hasOwn(framing, 'rotation');
  const hasPan = hasOwn(framing, 'pan') || hasOwn(framing, 'worldPan');
  let nextZoom = Math.max(framing.zoom ?? snapshot.metrics.zoom ?? 1, 0.001);
  const rotation = framing.rotation ?? 0;
  let nextViewState: WSIViewState = {
    ...snapshot.viewState,
    // The resolution is the scale of the map, for every slide on display. A
    // zoom level stands for another resolution on a slide with other levels.
    zoom:
      snapshot.viewState.resolution === undefined
        ? snapshot.viewState.zoom
        : undefined,
    centerIndex: snapshot.viewState.centerIndex
      ? [snapshot.viewState.centerIndex[0], snapshot.viewState.centerIndex[1]]
      : undefined,
  };

  const turnedView =
    (hasRotation && snapshot.resolvedView?.withRotation?.(rotation)) ||
    snapshot.resolvedView;
  let resolvedView = turnedView;
  const fitResolution = resolvedView?.state?.fitResolution;

  if (hasZoom && fitResolution && resolvedView?.withResolution) {
    resolvedView = resolvedView.withResolution(
      fitResolution / nextZoom,
      options.anchorCanvas
    );
    nextViewState = { ...resolvedView.state.viewState };

    // The zoom can stop at a limit of the map view before the one that was
    // asked for. The pan goes with the zoom that it stops at.
    if (nextViewState.resolution) {
      nextZoom = fitResolution / nextViewState.resolution;
    }
  }

  const currentZoom = snapshot.metrics.zoom ?? 1;
  const pixelSize = turnedView?.canvasPixelSize;
  const targetPan =
    hasPan &&
    getPatchCanvasPan(
      framing,
      [nextZoom, nextZoom],
      pixelSize && [
        (pixelSize[0] * currentZoom) / nextZoom,
        (pixelSize[1] * currentZoom) / nextZoom,
      ]
    );

  if (targetPan && resolvedView?.withPan) {
    nextViewState = { ...resolvedView.withPan(targetPan).state.viewState };
  }

  if (hasRotation) {
    nextViewState.rotation = rotation;
  }

  return nextViewState;
}
