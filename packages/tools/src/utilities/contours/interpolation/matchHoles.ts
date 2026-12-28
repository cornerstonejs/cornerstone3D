import type { Annotation, ContourHole } from '../../../types';
import { contourPlane } from '../../contourSegmentation/contourPlanes';
import {
  applyBoolean,
  BooleanOp,
} from '../../contourSegmentation/clipperBooleanOps';

/** Pair corresponding boundaries across planes. An explicit key must agree.
 * Otherwise require overlap with exactly one candidate in both directions.
 * Neither a local ID nor the position in an array identifies a track. */
export function matchHoles(
  owner: Annotation,
  right: ContourHole[] = [],
  useKeys = true
) {
  const left = owner.data.contour.holes ?? [];
  const result = new Map<ContourHole, ContourHole>();
  if (!left.length || !right.length) return result;
  const plane = contourPlane(owner);
  if (!plane) return result;
  const matches = (a: ContourHole, b: ContourHole) => {
    if (useKeys && (a.interpolationKey != null || b.interpolationKey != null))
      return a.interpolationKey === b.interpolationKey;
    return (
      applyBoolean(
        [{ outer: a.polyline.map(plane.project) }],
        [{ outer: b.polyline.map(plane.project) }],
        BooleanOp.Intersection
      ).length > 0
    );
  };
  for (const a of left) {
    const candidates = right.filter((b) => matches(a, b));
    if (candidates.length !== 1) continue;
    const [b] = candidates;
    if (left.every((x) => x === a || !matches(x, b))) result.set(b, a);
  }
  return result;
}
