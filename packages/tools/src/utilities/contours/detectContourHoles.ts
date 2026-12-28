import getNormal3 from '../math/polyline/getNormal3';

/**
 * Functions for detecting and dealing with holes within contours.
 * Expected Contour format:
 * {
 *   type,
 *   contourPoints
 * }
 */

/**
 * Checks if point is inside polygon defined by vertices array
 * Code from
 * https://stackoverflow.com/questions/22521982/check-if-point-is-inside-a-polygon
 * most original version based on:
 * https://wrf.ecse.rpi.edu/Research/Short_Notes/pnpoly.html/pnpoly.html
 * @param {*} point
 * @param {*} vertices
 * @returns
 */
const getIsPointInsidePolygon = (point, vertices) => {
  // Todo: this is a duplicated logic we should merge it with the other one
  // which is containsPoint in the utilities
  const x = point[0];
  const y = point[1];

  let inside = false;
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
    const xi = vertices[i][0],
      yi = vertices[i][1];
    const xj = vertices[j][0],
      yj = vertices[j][1];

    const intersect =
      yi > y != yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) {
      inside = !inside;
    }
  }

  return inside;
};

/** The two patient axes that show the slice best. The first two alone would
 * flatten a sagittal or coronal slice to a line. */
function sliceAxes([contour], points): number[] {
  if (!contour) return [];
  const ring = contour.contourPoints.map((index) => points[index]);
  const normal = getNormal3(ring).map(Math.abs);
  const dropped = normal.indexOf(Math.max(...normal));
  return [0, 1, 2].filter((axis) => axis !== dropped);
}

function outline({ contourPoints }, points, [u, v]: number[]) {
  const vertices = contourPoints.map((i) => [points[i][u], points[i][v]]);
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of vertices) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return { vertices, left, top, right, bottom };
}

/** Check if inner contour is completely surrounded by outer contour. */
function checkEnclosed(outer, inner) {
  return (
    outer.left <= inner.left &&
    outer.top <= inner.top &&
    outer.right >= inner.right &&
    outer.bottom >= inner.bottom &&
    inner.vertices.every((point) =>
      getIsPointInsidePolygon(point, outer.vertices)
    )
  );
}

/**
 * Mark closed contours that lie inside one another, and the ones around them,
 * as CLOSEDPLANAR_XOR
 * @param contours - contours of one slice, as indices into points
 * @param points - world coordinates of the slice
 */
export function processContourHoles(contours, points, useXOR = true) {
  // Add non-closed planars to contour list
  const openContours = contours.filter(
    (contour) => contour.type !== 'CLOSED_PLANAR'
  );

  // Find closed planar contours
  const closedContours = contours.filter(
    (contour) => contour.type === 'CLOSED_PLANAR'
  );

  const axes = sliceAxes(closedContours, points);
  const outlines = closedContours.map((contour) =>
    outline(contour, points, axes)
  );
  const nested = new Set<number>();
  outlines.forEach((outer, index) => {
    outlines.forEach((inner, innerIndex) => {
      if (index !== innerIndex && checkEnclosed(outer, inner)) {
        nested.add(index).add(innerIndex);
      }
    });
  });

  if (useXOR) {
    // Every ring of a nested set toggles the interior: a cavity, an island
    // inside it, and so on. List each of them once, or a pair would cancel.
    for (const index of nested) closedContours[index].type = 'CLOSEDPLANAR_XOR';
    return [...openContours, ...closedContours];
  }

  // Keyhole method, not implemented
  return openContours;
}

export default { processContourHoles };
