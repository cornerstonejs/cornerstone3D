import type { Types } from '@cornerstonejs/core';
import getNormal3 from './getNormal3';

const epsilon = 1e-6;

/**
 * The world axis on which every point of a polyline has the same coordinate.
 * Undefined for a polyline on an oblique plane, as the slices of a tilted
 * series are.
 */
export function getSharedDimensionIndex(
  polyline: Types.Point3[]
): number | undefined {
  for (let i = 0; i < 3; i++) {
    if (
      polyline.every((point) => Math.abs(point[i] - polyline[0][i]) < epsilon)
    ) {
      return i;
    }
  }
}

/**
 * Projects a planar polyline from 3D to 2D by dropping one dimension: the one
 * that all points share, or, on an oblique plane, the one closest to the normal
 * of the plane. A point of the plane is inside the projected polyline exactly
 * when it is inside the polyline.
 *
 * @param polyline - The polyline to be projected.
 * @returns The index of the dropped dimension (`sharedDimensionIndex`) and the
 * projected polyline in 2D.
 */
export function projectTo2D(polyline: Types.Point3[]) {
  let sharedDimensionIndex = getSharedDimensionIndex(polyline);

  if (sharedDimensionIndex === undefined) {
    const [x, y, z] = getNormal3(polyline).map(Math.abs);
    sharedDimensionIndex = z >= x && z >= y ? 2 : y >= x ? 1 : 0;
  }

  // convert polyline list and point to 2D
  const points2D = [] as Types.Point2[];

  const firstDim = (sharedDimensionIndex + 1) % 3;
  const secondDim = (sharedDimensionIndex + 2) % 3;

  for (let i = 0; i < polyline.length; i++) {
    points2D.push([polyline[i][firstDim], polyline[i][secondDim]]);
  }

  return {
    sharedDimensionIndex,
    projectedPolyline: points2D,
  };
}
