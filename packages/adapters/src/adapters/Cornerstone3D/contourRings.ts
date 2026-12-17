import { type Types, utilities } from '@cornerstonejs/core';
import { utilities as toolUtilities } from '@cornerstonejs/tools';
import { vec3 } from 'gl-matrix';

type Ring = Types.Point3[];
const { getNormal3 } = toolUtilities.math.polyline;

/**
 * PS3.3 C.18.6.1.2 and C.18.9 allow non-simple closed polygons. Walk the
 * outline once and each inner boundary in the opposite direction. Traverse
 * each connecting edge both ways, so it contributes no area. The primary
 * graphic alone thus describes the cutouts, even to a polygon reader that
 * knows nothing about Cornerstone's editing model.
 *
 * A 99CS3D observation records the vertex counts, excluding the closing
 * points and bridges. A negative count means we reversed that ring. This
 * distinguishes an editable hole from an ordinary retraced freehand stroke.
 */
export function joinContourRings(outer: Ring, holes: { polyline: Ring }[]) {
  const normal = getNormal3(outer);
  const path = [...outer, outer[0]];
  const counts = [outer.length];
  for (const { polyline } of holes) {
    // An incomplete ring has no interior. Bridging it would invalidate the
    // ring counts for every other hole on import.
    if (polyline.length < 3) continue;
    const reverse = vec3.dot(normal, getNormal3(polyline)) > 0;
    counts.push(reverse ? -polyline.length : polyline.length);
    const start = reverse ? polyline.length - 1 : 0;
    for (let i = 0; i < polyline.length; i++) {
      path.push(polyline[reverse ? start - i : i]);
    }
    path.push(polyline[start], outer[0]);
  }
  if (counts.length === 1) return;
  return { path, contourRings: counts.join(' ') };
}

/** Only split a marked path if every closing point and return edge agrees. */
export function splitContourRings(path: Ring, text: unknown) {
  if (typeof text !== 'string') return;
  const [outer, ...counts] = text.trim().split(/\s+/).map(Number);
  if (
    !counts.length ||
    !Number.isSafeInteger(outer) ||
    outer < 3 ||
    outer >= path.length ||
    !vec3.exactEquals(path[0], path[outer])
  )
    return;
  let start = outer + 1;
  const holes = [];
  for (const count of counts) {
    const end = start + Math.abs(count);
    if (
      !Number.isSafeInteger(count) ||
      Math.abs(count) < 3 ||
      end + 1 >= path.length ||
      !vec3.exactEquals(path[start], path[end]) ||
      !vec3.exactEquals(path[0], path[end + 1])
    )
      return;
    const polyline = path.slice(start, end);
    if (count < 0) polyline.reverse();
    holes.push({ polyline, holeId: utilities.uuidv4() });
    start = end + 2;
  }
  if (start !== path.length) return;
  return { polyline: path.slice(0, outer), holes, closed: true };
}
