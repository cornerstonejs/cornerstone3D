import type { Point2, Point3 } from '../types';

/**
 * The footprint of a slab: the part of the view plane whose rays, along the
 * normal of the plane and within half the thickness on each side, cross the
 * volume. It is larger than the cut of the plane itself, because a ray beside
 * that cut can still enter the volume in front of the plane or behind it.
 */

/** The coefficients of the edges of a footprint (`getSlabFootprint`). */
export const FOOTPRINT_EDGES = 12;

/**
 * How far beyond a face of the volume, in voxels, the shader still takes a ray
 * along that face for one on it, and a slab for one that reaches it. A pixel
 * can lie on a face exactly, and single precision then puts its ray a little to
 * either side: about 1e-4 of a voxel for a volume a metre from the origin of
 * the world. The CPU, in double precision, has a tolerance of its own
 * (`SOURCE_SLICE_INDEX_TOLERANCE`).
 */
export const SHADER_FACE_TOLERANCE = 1e-3;

/** A slice in the voxel index space of its volume. */
type IndexGrid = {
  startIndex: Point3;
  columnStep: Point3;
  rowStep: Point3;
  /** The change of the index for one millimetre along the normal. */
  normalStep: Point3;
};

/**
 * The polygon of a slab on its view plane: the corners of its footprint, in
 * order around it. It is cut out of a square that holds the volume, one edge
 * of the footprint after the other (`getSlabFootprint`), so it is the part of
 * the plane that the CPU samples. No step compares points for being equal or
 * on one line: a cut that rounding puts a little to one side moves the polygon
 * by as little.
 *
 * @param corners - The corners of the volume in world space, by corner number:
 *   bit 0 for the far side of the first axis, bit 1 for the second, bit 2 for
 *   the third
 * @param point - A point of the view plane
 * @param normal - The unit normal of the view plane
 * @param halfThickness - The reach of the slab on each side, in mm
 * @returns the corners of the polygon in world space; none for a slab beside
 *   the volume
 */
export function getSlabPolygon(
  corners: Point3[],
  point: Point3,
  normal: Point3,
  halfThickness: number
): Point3[] {
  const [first] = corners;
  const sides = [1, 2, 4].map((corner) => subtract(corners[corner], first));
  const volume = dot(sides[0], cross(sides[1], sides[2]));
  // The change of the position along each side of the volume, from 0 to 1, for
  // one millimetre in a direction. The sides can stand askew.
  const rates = [0, 1, 2].map(
    (axis) =>
      cross(sides[(axis + 1) % 3], sides[(axis + 2) % 3]).map(
        (value) => value / volume
      ) as Point3
  );
  const stepAlong = (direction: Point3) =>
    rates.map((rate) => dot(rate, direction)) as Point3;
  // The middle of the volume, moved onto the plane, is the origin of the
  // square, so the size of the numbers is that of the volume.
  const middle = corners[7].map((value, axis) => (value + first[axis]) / 2);
  const distance = dot(subtract(middle as Point3, point), normal);
  const origin = middle.map(
    (value, axis) => value - distance * normal[axis]
  ) as Point3;
  const [right, up] = getPlaneAxes(normal);
  const footprint = getSlabFootprint(
    {
      // The volume as one voxel, which reaches from -0.5 to 0.5.
      startIndex: stepAlong(normal.map((value) => -distance * value) as Point3),
      columnStep: stepAlong(right),
      rowStep: stepAlong(up),
      normalStep: stepAlong(normal),
    },
    [1, 1, 1],
    halfThickness
  );
  const radius = Math.max(
    ...corners.map((corner) =>
      Math.hypot(...subtract(corner, middle as Point3))
    )
  );
  const square: Point2[] = [
    [-radius, -radius],
    [radius, -radius],
    [radius, radius],
    [-radius, radius],
  ];
  const polygon = clipPolygon(square, footprint);

  return polygon.length < 3
    ? []
    : polygon.map(
        ([x, y]) =>
          origin.map(
            (value, axis) => value + x * right[axis] + y * up[axis]
          ) as Point3
      );
}

/**
 * The part of a convex polygon on the inner side of a list of edges, as
 * triples (a, b, c) with `a * x + b * y + c >= 0` inside.
 */
export function clipPolygon(
  polygon: Point2[],
  edges: ArrayLike<number>
): Point2[] {
  let points = polygon;

  for (let edge = 0; edge < edges.length && points.length; edge += 3) {
    const distanceOf = ([x, y]: Point2) =>
      edges[edge] * x + edges[edge + 1] * y + edges[edge + 2];
    const clipped: Point2[] = [];
    let previous = points[points.length - 1];

    for (const point of points) {
      const before = distanceOf(previous);
      const after = distanceOf(point);

      if (before < 0 !== after < 0) {
        const part = before / (before - after);

        clipped.push([
          previous[0] + part * (point[0] - previous[0]),
          previous[1] + part * (point[1] - previous[1]),
        ]);
      }

      if (after >= 0) {
        clipped.push(point);
      }

      previous = point;
    }

    points = clipped;
  }

  return points;
}

function dot(a: Point3, b: Point3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Point3, b: Point3): Point3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function subtract(a: Point3, b: Point3): Point3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/** Two unit vectors at right angles to each other in a plane. */
function getPlaneAxes(normal: Point3): [Point3, Point3] {
  const sizes = normal.map(Math.abs);
  const across: Point3 = [0, 0, 0];

  across[sizes.indexOf(Math.min(...sizes))] = 1;

  const right = cross(across, normal);
  const length = Math.hypot(...right);
  const unit = right.map((value) => value / length) as Point3;

  return [unit, cross(normal, unit)];
}

/**
 * The edges of the footprint of a slab on the grid of a slice, as
 * `FOOTPRINT_EDGES` triples (a, b, c): the ray of the pixel (column, row)
 * crosses the volume within the slab exactly when
 * `a * column + b * row + c >= 0` for every triple.
 *
 * The ray lies between the two faces of an axis for a range of distances from
 * the plane, and within the slab for another. The ranges have a distance in
 * common when each of them starts before each other one ends, which gives one
 * triple for each pair of a start and an end. With no thickness the triples
 * are those of the faces, the cut of the plane.
 *
 * @param tolerance - A distance in voxels to widen the volume by
 */
export function getSlabFootprint(
  grid: IndexGrid,
  dimensions: ArrayLike<number>,
  halfThickness: number,
  tolerance = 0
): Float64Array {
  const edges = new Float64Array(3 * FOOTPRINT_EDGES);
  let count = 0;
  // A coordinate, times the direction of the ray along its axis, so that the
  // distance grows with it: its value at pixel (0, 0), its steps, its rate per
  // millimetre and the two faces.
  const axes = [0, 1, 2].map((axis) => {
    const sign = grid.normalStep[axis] < 0 ? -1 : 1;
    const low = -0.5 - tolerance;
    const high = dimensions[axis] - 0.5 + tolerance;

    return {
      start: sign * grid.startIndex[axis],
      column: sign * grid.columnStep[axis],
      row: sign * grid.rowStep[axis],
      rate: Math.abs(grid.normalStep[axis]),
      near: sign > 0 ? low : -high,
      far: sign > 0 ? high : -low,
    };
  });
  const add = (a: number, b: number, c: number) => {
    const size = Math.hypot(a, b);
    // An edge that no pixel can cross holds for all of them, or for none.
    const scale = size > 0 ? 1 / size : 1;

    edges.set([a * scale, b * scale, c * scale], 3 * count++);
  };

  for (const one of axes) {
    // The ray enters this axis before it leaves the slab, and leaves the axis
    // after it enters the slab.
    add(one.column, one.row, one.start - one.near + one.rate * halfThickness);
    add(-one.column, -one.row, one.far - one.start + one.rate * halfThickness);

    for (const other of axes) {
      if (other !== one) {
        // The ray enters `one` before it leaves `other`.
        add(
          other.rate * one.column - one.rate * other.column,
          other.rate * one.row - one.rate * other.row,
          other.rate * (one.start - one.near) +
            one.rate * (other.far - other.start)
        );
      }
    }
  }

  return edges;
}

/** Whether a footprint, which is convex, holds every pixel of a grid whole. */
export function coversGrid(
  footprint: Float64Array,
  width: number,
  height: number
): boolean {
  for (const x of [-0.5, width - 0.5]) {
    for (const y of [-0.5, height - 0.5]) {
      for (let edge = 0; edge < footprint.length; edge += 3) {
        if (
          footprint[edge] * x + footprint[edge + 1] * y + footprint[edge + 2] <
          0
        ) {
          return false;
        }
      }
    }
  }

  return true;
}

/** The columns of a row of a grid that lie in a footprint. */
export function getFootprintRun(
  footprint: Float64Array,
  width: number,
  row: number,
  sample: Point2 = [0.5, 0.5]
): Point2 {
  const column = sample[0] - 0.5;
  const rowPosition = row + sample[1] - 0.5;
  let first = 0;
  let last = width - 1;

  for (let edge = 0; edge < footprint.length; edge += 3) {
    const step = footprint[edge];
    const distance =
      step * column + footprint[edge + 1] * rowPosition + footprint[edge + 2];

    if (step > 0) {
      first = Math.max(first, Math.ceil(-distance / step - 1e-6));
    } else if (step < 0) {
      last = Math.min(last, Math.floor(-distance / step + 1e-6));
    } else if (distance < 0) {
      first = width;
    }
  }

  return [first, last];
}

/**
 * The part of a ray that lies in the volume and in the slab, as the distances
 * from the view plane in mm, or undefined for a ray that misses the volume.
 *
 * @param index - The voxel index of the ray on the view plane
 * @param tolerance - A distance in voxels to widen the volume by
 */
export function getRayInVolume(
  index: Point3,
  normalStep: Point3,
  dimensions: ArrayLike<number>,
  halfThickness: number,
  tolerance = 0
): Point2 | undefined {
  let near = -halfThickness;
  let far = halfThickness;

  for (let axis = 0; axis < 3; axis++) {
    const rate = normalStep[axis];
    const low = -0.5 - tolerance - index[axis];
    const high = dimensions[axis] - 0.5 + tolerance - index[axis];

    if (rate === 0) {
      if (low > 0 || high < 0) {
        return;
      }
    } else {
      near = Math.max(near, Math.min(low / rate, high / rate));
      far = Math.min(far, Math.max(low / rate, high / rate));
    }
  }

  return near <= far ? [near, far] : undefined;
}
