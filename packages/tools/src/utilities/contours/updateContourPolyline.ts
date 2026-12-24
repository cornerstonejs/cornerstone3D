import { vec3 } from 'gl-matrix';
import { utilities as csUtils } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { ContourAnnotation } from '../../types';
import type { ContourWindingDirection } from '../../types/ContourAnnotation';
import * as math from '../math';
import { invalidateAnnotation } from '../../stateManagement/annotation/annotationState';

/** In canvas pixels. Another pane rounds an outline by less than this, and no
 * pane shows a move of this size. */
const OUTLINE_TOLERANCE = 0.001;

/** Whether two outlines have the same points in the same order. */
function isSameOutline(
  a: Types.Point3[] = [],
  b: Types.Point3[],
  tolerance: number
): boolean {
  return (
    a.length === b.length &&
    a.every((point, i) => vec3.squaredDistance(point, b[i]) <= tolerance ** 2)
  );
}

/**
 * Update the contour polyline data. Marks the annotation as changed when the
 * outline is another one: a spline makes its outline anew at every render, and
 * a flag at each of them would measure it for ever.
 * @param annotation - Contour annotation
 * @param viewport - Viewport
 * @param polylineData - Polyline data (points, winding direction and closed)
 * @param transforms - Methods to convert points to/from canvas and world spaces
 * @param options - Options
 *   - decimate: allow to set some parameters to decimate the polyline reducing
 *   the amount of points stored which also affects how fast it will draw the
 *   annotation in a viewport, compute the winding direction, append/remove
 *   contours and create holes. A higher `epsilon` value results in a polyline
 *   with less points.
 */
export default function updateContourPolyline(
  annotation: ContourAnnotation,
  polylineData: {
    points: Types.Point2[];
    closed?: boolean;
    targetWindingDirection?: ContourWindingDirection;
  },
  transforms: {
    canvasToWorld: (point: Types.Point2) => Types.Point3;
    worldToCanvas: (point: Types.Point3) => Types.Point2;
  },
  options?: {
    updateWindingDirection?: boolean;
    decimate?: {
      enabled?: boolean;
      epsilon?: number;
    };
  }
) {
  const { canvasToWorld, worldToCanvas } = transforms;
  const { data } = annotation;
  const { targetWindingDirection } = polylineData;
  let { points: polyline } = polylineData;
  let windingDirection = math.polyline.getWindingDirection(polyline);

  // Decimate the polyline to reduce tha amount of points
  if (options?.decimate?.enabled) {
    polyline = math.polyline.decimate(
      polylineData.points,
      options?.decimate?.epsilon
    );
  }

  let { closed } = polylineData;
  const numPoints = polyline.length;
  const polylineWorldPoints = new Array(numPoints);
  const currentPolylineWindingDirection =
    math.polyline.getWindingDirection(polyline);

  if (closed === undefined) {
    let currentClosedState = false;

    // With two points it is just a line and do not make sense to consider it closed
    if (polyline.length > 3) {
      const lastToFirstDist = math.point.distanceToPointSquared(
        polyline[0],
        polyline[numPoints - 1]
      );

      currentClosedState = csUtils.isEqual(0, lastToFirstDist);
    }

    closed = currentClosedState;
  }

  if (options?.updateWindingDirection !== false) {
    let updatedWindingDirection = targetWindingDirection;
    if (updatedWindingDirection === undefined) {
      updatedWindingDirection = windingDirection;
    }

    if (updatedWindingDirection !== windingDirection) {
      polyline.reverse();
    }

    const handlePoints = (data.handles?.points ?? []).map(worldToCanvas);

    if (handlePoints.length > 2) {
      const currentHandlesWindingDirection =
        math.polyline.getWindingDirection(handlePoints);

      if (currentHandlesWindingDirection !== updatedWindingDirection) {
        data.handles.points.reverse();
      }
    }

    windingDirection = updatedWindingDirection;
  }

  for (let i = 0; i < numPoints; i++) {
    polylineWorldPoints[i] = canvasToWorld(polyline[i]);
  }

  // The stored outline stays as long as it is the same one. Two panes of
  // another scale round it differently, and each would take the outline of the
  // other for a change, without end.
  const [x, y] = polyline[0] ?? [0, 0];
  const pixel = vec3.distance(canvasToWorld([x, y]), canvasToWorld([x + 1, y]));
  const isSame = isSameOutline(
    data.contour.polyline,
    polylineWorldPoints,
    pixel * OUTLINE_TOLERANCE
  );
  const isChanged = data.contour.closed !== closed || !isSame;

  if (!isSame) data.contour.polyline = polylineWorldPoints;
  data.contour.closed = closed;
  data.contour.windingDirection = windingDirection;

  if (isChanged) {
    invalidateAnnotation(annotation);
  }
}
