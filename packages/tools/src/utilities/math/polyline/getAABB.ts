import type { Types } from '@cornerstonejs/core';

/**
 * Calculates the axis-aligned bounding box (AABB) of a polyline.
 *
 * @param polyline - The polyline represented as an array of points.
 * @param options - Additional options for calculating the AABB.
 * @param options.isWorld - Indicates whether the polyline represents points in 3D space (true) or 2D space (false).
 *
 * @returns The AABB of the polyline. If the polyline represents points in 3D space, returns an AABB3 object with properties minX, maxX, minY, maxY, minZ, and maxZ. If the polyline represents points in 2D space, returns an AABB2 object with properties minX, maxX, minY, and maxY.
 */
export default function getAABB(
  polyline:
    | Types.Point2[]
    | Types.Point3[]
    | number[]
    | Float32Array
    | Float64Array,
  options?: {
    numDimensions: number;
  }
): Types.AABB2 | Types.AABB3 {
  // PolySeg sends flat meshes. Read them in place to avoid allocating a
  // temporary array and a separate JS object for every vertex.
  const flat = !Array.isArray(polyline[0]);
  const numDimensions = options?.numDimensions || 2;
  const is3D = numDimensions === 3;
  const stride = flat ? numDimensions : 1;
  if (flat && (stride < 1 || !Number.isInteger(polyline.length / stride))) {
    throw new RangeError('Invalid array length');
  }
  const coords = polyline as ArrayLike<number>;
  const points = polyline as Types.Point3[];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < polyline.length; i += stride) {
    const x = flat ? coords[i] : points[i][0];
    const y = flat ? coords[i + 1] : points[i][1];
    const z = flat ? coords[i + 2] : points[i][2];

    // No Math.min/max calls for better performance
    minX = minX < x ? minX : x;
    minY = minY < y ? minY : y;
    maxX = maxX > x ? maxX : x;
    maxY = maxY > y ? maxY : y;

    if (is3D) {
      minZ = minZ < z ? minZ : z;
      maxZ = maxZ > z ? maxZ : z;
    }
  }

  return is3D
    ? { minX, maxX, minY, maxY, minZ, maxZ } // AABB3
    : { minX, maxX, minY, maxY }; // AABB2
}
