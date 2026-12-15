import { displaySetRegistry, utilities, type Types } from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';
import type { Annotation } from '../../types';
import getNormal3 from '../math/polyline/getNormal3';

/** A spatial operation runs in millimetres on the original plane. Navigating
 * or zooming a viewport must not move the result onto its current slice. */
export function contourPlane(annotation: Annotation) {
  const points = annotation.data.contour.polyline;
  if (!points?.length) return;
  const reference = annotation.metadata;
  const n = vec3.create();
  vec3.normalize(n, reference.viewPlaneNormal ?? getNormal3(points));
  if (!vec3.length(n)) return;
  const first = Array.from<number>(n).find((v) => Math.abs(v) > 1e-5);
  if (first < 0) vec3.negate(n, n);
  const axis: Types.Point3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = vec3.cross(vec3.create(), axis, n);
  vec3.normalize(u, u);
  const v = vec3.cross(vec3.create(), n, u);
  const distance = vec3.dot(n, points[0]);
  const { FrameOfReferenceUID, displaySetId, referencedImageId, volumeId } =
    reference;
  const series = displaySetId && displaySetRegistry.get(displaySetId);
  const group =
    reference.dimensionGroupNumber ??
    utilities.getImageDimensionGroup(series?.imageIds, referencedImageId);
  const key = JSON.stringify([
    FrameOfReferenceUID,
    displaySetId ?? volumeId ?? referencedImageId,
    group,
    ...Array.from<number>(n).map((x) => Math.round(x * 1e5)),
    Math.round(distance * 1000),
  ]);
  return {
    key,
    distanceToPlane: (point: Types.Point3) =>
      Math.abs(vec3.dot(n, point) - distance),
    project: (point: Types.Point3): Types.Point2 => [
      vec3.dot(point, u),
      vec3.dot(point, v),
    ],
    world: ([x, y]: Types.Point2): Types.Point3 =>
      [0, 1, 2].map(
        (i) => u[i] * x + v[i] * y + n[i] * distance
      ) as Types.Point3,
  };
}

/** Return closed rings without appending a vertex to the stored contour. */
export function ring(points: Types.Point2[]) {
  const a = points[0],
    b = points.at(-1);
  return a && (a[0] !== b[0] || a[1] !== b[1]) ? [...points, a] : points;
}
