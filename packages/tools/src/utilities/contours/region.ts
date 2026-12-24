import { utilities, type Types } from '@cornerstonejs/core';
import type { Annotation, Contour, ContourHole } from '../../types';
import {
  contourPlane,
  PLANE_TOLERANCE_MM,
} from '../contourSegmentation/contourPlanes';
import containsPoint from '../math/polyline/containsPoint';
import getSignedArea from '../math/polyline/getSignedArea';
import areLineSegmentsIntersecting from '../math/polyline/areLineSegmentsIntersecting';
import distanceToPointSquared from '../math/line/distanceToPointSquared';

type Edge = {
  ring: number;
  /** The place of `a` in its ring. */
  index: number;
  a: Types.Point2;
  b: Types.Point2;
  left: number;
  right: number;
};

/** Adjacent edges share one endpoint. Reject backtracking at that vertex. */
function crosses({ a, b }: Edge, { a: c, b: d }: Edge) {
  if (a === d || b === c) {
    const [p, q, r] = b === c ? [a, b, d] : [c, d, b];
    const x = p[0] - q[0],
      y = p[1] - q[1],
      u = r[0] - q[0],
      v = r[1] - q[1];
    return Math.abs(x * v - y * u) < 1e-10 && x * u + y * v > 0;
  }
  if (
    Math.max(a[1], b[1]) < Math.min(c[1], d[1]) ||
    Math.max(c[1], d[1]) < Math.min(a[1], b[1])
  )
    return false;
  return areLineSegmentsIntersecting(a, b, c, d);
}

// Boundaries from a mesh may meet at a single shared vertex. Use a
// midpoint away from that contact to distinguish disjoint interiors.
function midpoint([a, b]: Types.Point2[]): Types.Point2 {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

function sharedVertex(one: Edge, two: Edge) {
  for (const a of [one.a, one.b])
    for (const b of [two.a, two.b])
      if (a[0] === b[0] && a[1] === b[1]) return a;
}

const isSamePoint = (a: Types.Point2, b: Types.Point2) =>
  a[0] === b[0] && a[1] === b[1];

/** Two lobes of one outline can meet at a vertex, as in a figure eight that is
 * stored as one ring. There the ring passes the vertex twice. The passes only
 * touch when both sides of one lie on the same side of the other. */
function onlyTouches(ring: Types.Point2[], one: Edge, two: Edge) {
  const vertex = sharedVertex(one, two);
  if (!vertex) return false;
  const angles = [one, two]
    .flatMap((edge) => {
      const at = edge.index + (isSamePoint(edge.a, vertex) ? 0 : 1);
      return [
        ring[(at + ring.length - 1) % ring.length],
        ring[(at + 1) % ring.length],
      ];
    })
    .map(([x, y]) => Math.atan2(y - vertex[1], x - vertex[0]));
  const [out, ...others] = angles
    .slice(1)
    .map((angle) => (angle - angles[0] + 4 * Math.PI) % (2 * Math.PI));
  // An edge that runs back over another one is no contact at a point.
  const isApart = (angle: number, from: number) =>
    Math.abs(angle - from) > 1e-10;
  return (
    [out, ...others].every(
      (angle) => isApart(angle, 0) && isApart(angle, 2 * Math.PI)
    ) &&
    others.every((angle) => isApart(angle, out)) &&
    isApart(others[0], others[1]) &&
    others[0] < out === others[1] < out
  );
}

/** Test the full boundary (including concavities), in the owner's plane.
 * Do not round to image pixels. Narrow channels can be intentional. */
export function validRegion(
  annotation: Annotation,
  contour: Contour = annotation.data.contour,
  addedHole?: ContourHole
): boolean {
  const holes = contour?.holes ?? [];
  if (!Array.isArray(holes)) return false;
  if (!holes.length) return true;
  if (!contour.closed || !(contour.polyline?.length >= 3)) return false;
  const plane = contourPlane({ ...annotation, data: { contour } });
  if (!plane) return false;
  const edges: Edge[] = [];
  const rings: Types.Point2[][] = [];
  for (const points of [contour.polyline, ...holes.map((h) => h?.polyline)]) {
    if (
      !Array.isArray(points) ||
      points.length < 3 ||
      points.some(
        (p) =>
          p?.length !== 3 ||
          !p.every(Number.isFinite) ||
          plane.distanceToPlane(p) > PLANE_TOLERANCE_MM
      )
    )
      return false;
    let ring = points.map(plane.project);
    // Joined lobes and livewire outlines repeat a point in place.
    if (!rings.length)
      ring = ring.filter((p, i) => !i || !isSamePoint(p, ring[i - 1]));
    const first = ring[0],
      last = ring.at(-1);
    if (first[0] === last[0] && first[1] === last[1]) ring.pop();
    if (ring.length < 3 || !(Math.abs(getSignedArea(ring)) > 1e-10))
      return false;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i],
        b = ring[(i + 1) % ring.length];
      if (a[0] === b[0] && a[1] === b[1]) return false;
      edges.push({
        ring: rings.length,
        index: i,
        a,
        b,
        left: Math.min(a[0], b[0]),
        right: Math.max(a[0], b[0]),
      });
    }
    if (
      rings.length &&
      !containsPoint(rings[0], midpoint(ring), { closed: true })
    )
      return false;
    for (let i = 1; i < rings.length; i++)
      if (
        containsPoint(rings[i], midpoint(ring), { closed: true }) ||
        containsPoint(ring, midpoint(rings[i]), { closed: true })
      )
        return false;
    rings.push(ring);
  }
  // Compare only edges with overlapping bounding boxes.
  edges.sort((a, b) => a.left - b.left);
  const contacts = new Map<string, Types.Point2>();
  for (let i = 0; i < edges.length; i++) {
    const one = edges[i];
    for (let j = i + 1; j < edges.length && edges[j].left <= one.right; j++) {
      const two = edges[j];
      if (!crosses(one, two)) continue;
      if (one.ring === two.ring) {
        if (one.ring === 0 && onlyTouches(rings[0], one, two)) continue;
        return false;
      }
      // Direct hole insertion requires a gap on every side. Preserve an
      // existing tangency between other rings when editing this region.
      if (
        addedHole &&
        (holes[one.ring - 1] === addedHole || holes[two.ring - 1] === addedHole)
      )
        return false;
      const point = sharedVertex(one, two);
      if (!point) return false;
      const key =
        one.ring < two.ring
          ? one.ring + ':' + two.ring
          : two.ring + ':' + one.ring;
      const previous = contacts.get(key);
      if (previous && (point[0] !== previous[0] || point[1] !== previous[1]))
        return false;
      contacts.set(key, point);
    }
  }
  return true;
}

export function validateRegion(record: Annotation) {
  if (!record.data?.contour) return;
  if (record.parentAnnotationUID || record.childAnnotationUIDs?.length)
    throw new Error(
      'Use data.contour.holes or annotation.state.importLegacyAnnotations for linked contours'
    );
  if (!validRegion(record))
    throw new Error(
      'Expected simple, non-overlapping holes inside a closed contour on the same plane'
    );
}

/** Local handles expire when a record is replaced, even with the same UID. */
export function initializeHoles(record: Annotation) {
  const contour = record.data?.contour;
  if (contour?.holes?.length) {
    contour.holes = contour.holes.map((h) => ({
      ...h,
      holeId: utilities.uuidv4(),
    }));
  }
}

export function holeFromAnnotation({ data }: Annotation): ContourHole {
  const spline = data.spline as ContourHole['spline'];
  return utilities.deepClone({
    polyline: data.contour.polyline,
    ...(data.handles && { handles: data.handles }),
    ...(spline && {
      spline: { type: spline.type, resolution: spline.resolution },
    }),
  });
}

export type ContourBoundaryHit = { annotationUID: string; holeId?: string };

/** Return the closest boundary within the supplied canvas-pixel tolerance.
 * The empty interior of a hole is never a boundary hit. */
export function findContourBoundary(
  annotation: Annotation,
  viewport: Types.IViewport,
  point: Types.Point2,
  proximity: number
): ContourBoundaryHit | undefined {
  const contour = annotation.data.contour;
  if (!contour?.polyline?.length) return;
  let hit: ContourBoundaryHit;
  let min = proximity * proximity;
  function visit(points: Types.Point3[], closed: boolean, holeId?: string) {
    if (!points.length) return;
    let prev = viewport.worldToCanvas(closed ? points.at(-1) : points[0]);
    for (let i = closed ? 0 : 1; i < points.length; i++) {
      const current = viewport.worldToCanvas(points[i]);
      const distance = distanceToPointSquared(prev, current, point);
      if (distance <= min) {
        min = distance;
        hit = holeId
          ? { annotationUID: annotation.annotationUID, holeId }
          : { annotationUID: annotation.annotationUID };
      }
      prev = current;
    }
  }
  visit(contour.polyline, contour.closed);
  for (const hole of contour.holes ?? [])
    visit(hole.polyline, true, hole.holeId);
  return hit;
}
