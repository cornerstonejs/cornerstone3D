import type { Point2, Point3 } from '../../../types';
import { normalizePlanarScale } from './planarCameraScale';
import { normalizePlanarViewState } from './planarViewState';
import type { PlanarViewState } from './PlanarViewportTypes';

/**
 * Derives a canvas-space pan for semantic planar state before data geometry is
 * available.
 */
export function getPlanarProjectionFallbackPan(
  viewState: PlanarViewState,
  canvasWidth: number,
  canvasHeight: number
): Point2 {
  const anchorCanvas = viewState.anchorCanvas ?? [0.5, 0.5];
  const anchorWorld = viewState.anchorWorld ?? [0, 0, 0];
  const [scaleX, scaleY] = normalizePlanarScale(viewState.scale);

  return [
    (0 - anchorWorld[0]) * scaleX + (anchorCanvas[0] - 0.5) * canvasWidth,
    (0 - anchorWorld[1]) * scaleY + (anchorCanvas[1] - 0.5) * canvasHeight,
  ];
}

/**
 * Applies a fallback canvas-space pan by moving the normalized anchor canvas.
 */
export function getPlanarProjectionFallbackViewStateWithPan(
  viewState: PlanarViewState,
  nextPan: Point2,
  canvasWidth: number,
  canvasHeight: number
): PlanarViewState {
  const currentPan = getPlanarProjectionFallbackPan(
    viewState,
    canvasWidth,
    canvasHeight
  );
  const [ax, ay] = viewState.anchorCanvas ?? [0.5, 0.5];
  const deltaX = nextPan[0] - currentPan[0];
  const deltaY = nextPan[1] - currentPan[1];

  return normalizePlanarViewState({
    ...viewState,
    anchorCanvas: [
      ax + deltaX / Math.max(canvasWidth, 1),
      ay + deltaY / Math.max(canvasHeight, 1),
    ],
    displayArea: undefined,
  });
}

/**
 * The world point under a canvas point, for semantic planar state before data
 * geometry is available: one unit of the world is one canvas pixel at scale 1.
 */
export function getPlanarProjectionFallbackCanvasToWorld(
  viewState: PlanarViewState,
  canvasPos: Point2,
  canvasWidth: number,
  canvasHeight: number
): Point3 {
  const anchorCanvas = viewState.anchorCanvas ?? [0.5, 0.5];
  const anchorWorld = viewState.anchorWorld ?? [0, 0, 0];
  const [scaleX, scaleY] = normalizePlanarScale(viewState.scale);

  return [
    anchorWorld[0] + (canvasPos[0] - anchorCanvas[0] * canvasWidth) / scaleX,
    anchorWorld[1] + (canvasPos[1] - anchorCanvas[1] * canvasHeight) / scaleY,
    anchorWorld[2],
  ];
}

/** The canvas point of a world point, the inverse of the function above. */
export function getPlanarProjectionFallbackWorldToCanvas(
  viewState: PlanarViewState,
  worldPos: Point3,
  canvasWidth: number,
  canvasHeight: number
): Point2 {
  const anchorCanvas = viewState.anchorCanvas ?? [0.5, 0.5];
  const anchorWorld = viewState.anchorWorld ?? [0, 0, 0];
  const [scaleX, scaleY] = normalizePlanarScale(viewState.scale);

  return [
    (worldPos[0] - anchorWorld[0]) * scaleX + anchorCanvas[0] * canvasWidth,
    (worldPos[1] - anchorWorld[1]) * scaleY + anchorCanvas[1] * canvasHeight,
  ];
}
