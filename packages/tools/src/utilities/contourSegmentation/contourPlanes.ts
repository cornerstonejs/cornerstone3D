import { displaySetRegistry, utilities, type Types } from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';
import type { Annotation } from '../../types';
import getNormal3 from '../math/polyline/getNormal3';

/** RTSTRUCT writers commonly round to hundredths of a millimetre. That moves
 * a vertex by at most 0.005 mm along each axis, 0.0087 mm in space. */
export const PLANE_TOLERANCE_MM = 0.01;

/** A spatial operation runs in millimetres on the original plane. Navigating
 * or zooming a viewport must not move the result onto its current slice. */
export function contourPlane(annotation: Annotation) {
  const points = annotation.data.contour.polyline;
  if (!points?.length) return;
  const n = vec3.create();
  vec3.normalize(n, annotation.metadata.viewPlaneNormal ?? getNormal3(points));
  if (!vec3.length(n)) return;
  const first = Array.from<number>(n).find((v) => Math.abs(v) > 1e-5);
  if (first < 0) vec3.negate(n, n);
  const axis: Types.Point3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = vec3.cross(vec3.create(), axis, n);
  vec3.normalize(u, u);
  const v = vec3.cross(vec3.create(), n, u);
  const distance = meanDistance(points, n);
  return {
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

/** Rounding puts single vertices off the plane. Measure at the centroid, and
 * relative to one vertex, so that points on one plane keep its exact depth. */
export function meanDistance(points: Types.Point3[], normal: vec3) {
  const base = vec3.dot(normal, points[0]);
  return (
    base +
    points.reduce((sum, p) => sum + (vec3.dot(normal, p) - base), 0) /
      points.length
  );
}

type Slice = {
  frame?: string;
  imageId?: string;
  group?: number;
  points: Types.Point3[];
  plane: ReturnType<typeof contourPlane>;
};

function sliceOf(annotation: Annotation): Slice | undefined {
  const plane = contourPlane(annotation);
  if (!plane) return;
  const { FrameOfReferenceUID, displaySetId, referencedImageId } =
    annotation.metadata;
  const series = displaySetId && displaySetRegistry.get(displaySetId);
  return {
    frame: FrameOfReferenceUID,
    imageId: referencedImageId,
    group:
      annotation.metadata.dimensionGroupNumber ??
      utilities.getImageDimensionGroup(series?.imageIds, referencedImageId),
    points: annotation.data.contour.polyline,
    plane,
  };
}

/** Two contours that name one image are on its slice, however coarsely their
 * coordinates were rounded. A reference is optional in an RTSTRUCT, and a
 * contour on a reformatted plane has none. Then compare positions, whichever
 * series the contours were drawn on. */
function onSameSlice(a: Slice, b: Slice) {
  if (a.frame !== b.frame) return false;
  if (a.group != null && b.group != null && a.group !== b.group) return false;
  if (a.imageId && b.imageId) return a.imageId === b.imageId;
  const contains = ({ plane }: Slice, { points }: Slice) =>
    points.every((p) => plane.distanceToPlane(p) <= PLANE_TOLERANCE_MM);
  // The rounded normal of a small ring is too noisy to judge a distant one.
  return contains(a, b) || contains(b, a);
}

/** Select the contours that lie on the slice of the source. */
export function sameSliceAs(source: Annotation) {
  const slice = sliceOf(source);
  return (candidate: Annotation) => {
    const other = slice && sliceOf(candidate);
    return !!other && onSameSlice(slice, other);
  };
}

/** Group items by the slice of their contour. Contours that name an image come
 * first. One that names none joins them only if a single slice fits, because
 * images of different phases can share a position. */
export function groupBySlice<T>(
  items: readonly T[],
  contourOf: (item: T) => Annotation
): T[][] {
  const groups: { slice: Slice; items: T[] }[] = [];
  const unnamed: { slice: Slice; item: T }[] = [];
  const add = (slice: Slice, item: T, group?: (typeof groups)[number]) => {
    if (group) group.items.push(item);
    else groups.push({ slice, items: [item] });
  };
  for (const item of items) {
    const slice = sliceOf(contourOf(item));
    if (!slice) continue;
    if (slice.imageId)
      add(
        slice,
        item,
        groups.find((g) => onSameSlice(g.slice, slice))
      );
    else unnamed.push({ slice, item });
  }
  const named = groups.slice();
  for (const { slice, item } of unnamed) {
    const fits = named.filter((g) => onSameSlice(g.slice, slice));
    add(
      slice,
      item,
      fits.length === 1
        ? fits[0]
        : groups.slice(named.length).find((g) => onSameSlice(g.slice, slice))
    );
  }
  return groups.map((g) => g.items);
}

/** Return closed rings without appending a vertex to the stored contour. */
export function ring(points: Types.Point2[]) {
  const a = points[0],
    b = points.at(-1);
  return a && (a[0] !== b[0] || a[1] !== b[1]) ? [...points, a] : points;
}
