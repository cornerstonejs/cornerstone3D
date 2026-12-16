import { utilities, type Types } from '@cornerstonejs/core';
import type { Annotation } from '../../types';
import containsPoint from '../math/polyline/containsPoint';
import getSignedArea from '../math/polyline/getSignedArea';
import { contourPlane } from '../contourSegmentation/contourPlanes';
import {
  applyBoolean,
  BooleanOp,
  type PolygonWithHoles,
} from '../contourSegmentation/clipperBooleanOps';
import { validateRegion, initializeHoles } from './region';

// A planar mesh cut can produce a figure-eight void. Clipper may emit
// both lobes as one path with the crossing vertex twice. Split exactly
// there so each boundary has its own hit identity and neither loses area.
function simpleLoops(points: Types.Point2[]): Types.Point2[][] {
  const paths = [points];
  const loops: Types.Point2[][] = [];
  while (paths.length) {
    const path = paths.pop();
    const seen = new Map<string, number>();
    let split = false;
    for (let i = 0; i < path.length; i++) {
      const key = path[i].join(',');
      const first = seen.get(key);
      if (first === undefined) {
        seen.set(key, i);
        continue;
      }
      paths.push(
        path.slice(first, i),
        path.slice(i).concat(path.slice(0, first))
      );
      split = true;
      break;
    }
    if (!split && path.length >= 3) loops.push(path);
  }
  return loops;
}

// A cut through a shared vertex can also return an outer path that
// doubles back through that vertex to describe a void. Clipper emits
// positive outer paths and negative inner paths in the plane basis.
function separateContacts({
  outer,
  holes = [],
}: PolygonWithHoles): PolygonWithHoles[] {
  const rings = [outer, ...holes].flatMap(simpleLoops);
  const regions: PolygonWithHoles[] = [];
  const voids: Types.Point2[][] = [];
  for (const ring of rings) {
    const area = getSignedArea(ring);
    if (area > 0) regions.push({ outer: ring });
    if (area < 0) voids.push(ring);
  }
  if (regions.length > 1)
    regions.sort((a, b) => getSignedArea(a.outer) - getSignedArea(b.outer));
  for (const hole of voids) {
    const [a, b] = hole;
    const point: Types.Point2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const owner = regions.find((r) =>
      containsPoint(r.outer, point, { closed: false })
    );
    if (!owner) throw new Error('A contour hole has no enclosing boundary');
    (owner.holes ??= []).push(hole);
  }
  return regions;
}

// Each input to Clipper uses even-odd fill. Combine disjoint sets in
// pairs so overlaps never cancel within one input. Preserve the holes
// belonging to each solid until its union with the other solid.
function unionSolids(polygons: PolygonWithHoles[]): PolygonWithHoles[] {
  let sets = polygons.map((polygon) => [polygon]);
  while (sets.length > 1) {
    const merged: PolygonWithHoles[][] = [];
    for (let i = 0; i < sets.length; i += 2) {
      merged.push(
        i + 1 < sets.length
          ? applyBoolean(sets[i], sets[i + 1], BooleanOp.Union, 8)
          : sets[i]
      );
    }
    sets = merged;
  }
  return sets[0] ?? [];
}

/** Build regions on each original patient plane. Mesh and RT XOR rings
 * have parity semantics. Independent stored regions are additive. */
export function createContourRegions(
  records: Annotation[],
  operation: 'xor' | 'union' = 'xor'
): Annotation[] {
  const planes = new Map<string, Annotation[]>();
  for (const item of records) {
    const plane = contourPlane(item);
    if (
      !plane ||
      item.data.contour.polyline.some(
        (p) => !(plane.distanceToPlane(p) <= 0.001)
      )
    )
      throw new Error('Expected coplanar contour points');
    const key = JSON.stringify([plane.key, item.metadata.referencedImageId]);
    if (!planes.has(key)) planes.set(key, []);
    planes.get(key).push(item);
  }
  const result: Annotation[] = [];
  for (const group of planes.values()) {
    const [template] = group;
    if (group.length === 1) {
      result.push(template);
      continue;
    }
    const plane = contourPlane(template);
    const polygons = group.map((item) => ({
      outer: item.data.contour.polyline.map(plane.project),
      holes: item.data.contour.holes?.map((h) => h.polyline.map(plane.project)),
    }));
    const combined =
      operation === 'union'
        ? unionSolids(polygons)
        : applyBoolean(polygons.slice(1), [polygons[0]], BooleanOp.Xor, 8);
    for (const { outer, holes } of combined.flatMap(separateContacts)) {
      const item = utilities.deepClone(template);
      item.annotationUID = utilities.uuidv4();
      item.data.contour = { closed: true, polyline: outer.map(plane.world) };
      if (holes?.length) {
        item.data.contour.holes = holes.map((h) => ({
          polyline: h.map(plane.world),
        }));
        validateRegion(item);
        initializeHoles(item);
      }
      result.push(item);
    }
  }
  return result;
}
