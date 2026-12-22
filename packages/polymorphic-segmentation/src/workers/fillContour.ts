import type { Types } from '@cornerstonejs/core';
import {
  createPolylineShape,
  getIndexSpaceNormal,
  getVoxelThicknessAlongNormal,
  iterateVoxelsInShape,
  type VolumeGeometry,
} from '@cornerstonejs/core/utilities/voxelSlab/index';
import transformWorldToIndex from '@cornerstonejs/core/utilities/transformWorldToIndex';
import { getBoundingBoxAroundShapeWorld } from '@cornerstonejs/tools/utilities/boundingBox/getBoundingBoxAroundShape';
import isClosed from '@cornerstonejs/tools/utilities/math/polyline/isClosed';
import {
  getSharedDimensionIndex,
  projectTo2D,
} from '@cornerstonejs/tools/utilities/math/polyline/projectTo2D';
import { vec3 } from 'gl-matrix';
import { createGrid, getAxes, getVoxelAxes, type Axis } from './grid';
import { readRing, type Contour } from './contourData';

type Ring = Types.Point2[];

// First sample >= value for Y, or > value for X.
function boundary(samples: Float64Array, value: number, upper = false) {
  let lo = 0;
  let hi = samples.length;
  while (lo < hi) {
    const mid = (hi + lo) >>> 1;
    if (upper ? samples[mid] <= value : samples[mid] < value) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function crossingX(x1: number, y1: number, x2: number, y2: number, y: number) {
  // Keep the same arithmetic order and maxX check as containsPoint.
  return x1 === x2
    ? x1
    : Math.min(((y - y1) * (x2 - x1)) / (y2 - y1) + x1, Math.max(x1, x2));
}

function crossings(ring: Ring, x: Axis, y: Axis, top: number, bottom: number) {
  const rows: number[][] = [];
  if (ring.length < 3) {
    return rows;
  }
  const edges = ring.length - (isClosed(ring) ? 1 : 0);
  for (let i = 0; i < edges; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[i + 1] ?? ring[0];
    if (y1 === y2) {
      continue;
    }
    // Match containsPoint exactly. Edges include minY, exclude maxY, and
    // a ray at the crossing itself counts. Do not reorder the arithmetic.
    const first = Math.max(top, boundary(y.positions, Math.min(y1, y2)));
    const end = Math.min(bottom, boundary(y.positions, Math.max(y1, y2)));
    for (let row = first; row < end; row++) {
      const column = boundary(
        x.positions,
        crossingX(x1, y1, x2, y2, y.positions[row]),
        true
      );
      (rows[row] ??= []).push(column);
    }
  }
  return rows;
}

// Pair crossings from the right, just like the horizontal ray in containsPoint.
// A nearly closed line can have an odd count, leaving a span at the left edge.
function spans(
  row: number[],
  first: number,
  end: number,
  paint: (a: number, b: number) => void
) {
  if (!row) {
    return;
  }
  row.sort((a, b) => a - b);
  for (let i = row.length - 1; i >= 0; i -= 2) {
    const a = Math.max(first, row[i - 1] ?? first);
    const b = Math.min(end, row[i]);
    if (a < b) {
      paint(a, b);
    }
  }
}

/** Visit the runs of samples inside a ring, row by row. `skip` marks the samples
 * of the row that lie in a hole. Holes form a union. */
function scanRing(
  ring: Ring,
  holes: Ring[],
  x: Axis,
  y: Axis,
  [first, end]: number[],
  [top, bottom]: number[],
  paint: (row: number, a: number, b: number, skip?: Uint8Array) => void
) {
  const outline = crossings(ring, x, y, top, bottom);
  const interiors = holes.map((hole) => crossings(hole, x, y, top, bottom));
  const skip = interiors.length
    ? new Uint8Array(x.positions.length)
    : undefined;
  for (let j = top; j < bottom; j++) {
    if (!outline[j]) {
      continue;
    }
    if (skip) {
      skip.fill(0, first, end);
      for (const hole of interiors) {
        spans(hole[j], first, end, (a, b) => skip.fill(1, a, b));
      }
    }
    spans(outline[j], first, end, (a, b) => paint(j, a, b, skip));
  }
}

function fillRows(
  axes: Axis[],
  normal: number,
  bounds: Types.BoundsIJK,
  ring: Ring,
  holes: Ring[],
  data,
  label: number
) {
  const x = axes[(normal + 1) % 3];
  const y = axes[(normal + 2) % 3];
  const z = axes[normal];
  let offset = 0;
  const ranges = axes.map(({ dimension, positions, stride }) => {
    const [a, b] = bounds[dimension];
    const lo = Math.max(0, Math.min(a, b));
    const hi = Math.min(positions.length, Math.max(a, b) + 1);
    if (stride < 0) {
      offset -= stride * (positions.length - 1);
      return [positions.length - hi, positions.length - lo];
    }
    return [lo, hi];
  });
  const columns = ranges[(normal + 1) % 3];
  const rows = ranges[(normal + 2) % 3];
  const [near, far] = ranges[normal];
  if (columns[0] >= columns[1] || rows[0] >= rows[1] || near >= far) {
    return;
  }

  // Leave existing labels inside holes untouched.
  scanRing(ring, holes, x, y, columns, rows, (j, a, b, skip) => {
    for (let k = near; k < far; k++) {
      const base = offset + k * z.stride + j * y.stride;
      if (!skip && x.stride === 1) {
        data.fill(label, base + a, base + b);
      } else {
        for (let i = a; i < b; i++) {
          if (!skip?.[i]) {
            data[base + i * x.stride] = label;
          }
        }
      }
    }
  });
}

// Coordinates of an RTSTRUCT are often rounded to hundredths of a millimetre.
const ROUNDING_MM = 0.01;

/** The unit normal of the plane through a ring, from its two longest arms. The
 * signed area can vanish, for a ring that crosses itself. Undefined for a ring
 * that is no wider than `minWidth`, in millimetres. */
function ringNormal(
  ring: Types.Point3[],
  minWidth: number
): Types.Point3 | undefined {
  // Plain arrays keep the precision that a Float32Array would lose.
  const arm: Types.Point3 = [0, 0, 0];
  const along: Types.Point3 = [0, 0, 0];
  const normal: Types.Point3 = [0, 0, 0];
  for (const point of ring) {
    vec3.sub(arm, point, ring[0]);
    if (vec3.squaredLength(arm) > vec3.squaredLength(along))
      vec3.copy(along, arm);
  }
  for (const point of ring) {
    vec3.cross(arm, along, vec3.sub(arm, point, ring[0]));
    if (vec3.squaredLength(arm) > vec3.squaredLength(normal))
      vec3.copy(normal, arm);
  }
  if (vec3.length(normal) <= minWidth * vec3.length(along)) return;
  return vec3.normalize(normal, normal) as Types.Point3;
}

/**
 * Fills a contour that does not lie along the rows, columns and slices of the
 * grid: any contour on a rotated or tilted grid, or one on an oblique plane.
 *
 * The mask is one layer of voxels. On a slice of the grid it is that slice. On
 * any other plane it has every voxel that the plane goes through, as a brush
 * paints it, so it has no gaps and contours one voxel apart fill a volume.
 */
function createPlaneFiller(
  imageData,
  volume: VolumeGeometry,
  write: (offset: number, label: number) => void
) {
  const { dimensions, spacing, origin, direction } = volume;
  const axes = getVoxelAxes(imageData);
  const signs = axes.map(({ stride }) => Math.sign(stride));
  const rounding = Math.min(ROUNDING_MM, 0.05 * Math.min(...spacing));
  const toVoxels = (point: Types.Point3) =>
    imageData.worldToIndex(point) as Types.Point3;

  /** The ring on two axes. One that runs through voxel centres, as 5.x traced a
   * mask, must not win or lose single voxels to its rounded coordinates. */
  function flatten(points: Types.Point3[], u: number, v: number): Ring {
    const [a, b] = [axes[u].dimension, axes[v].dimension];
    const isTraced = points.every((p) =>
      [a, b].every(
        (n) => Math.abs(p[n] - Math.round(p[n])) * spacing[n] <= rounding
      )
    );
    return points.map((p) =>
      [p[a], p[b]].map(
        (value, n) => (isTraced ? Math.round(value) : value) * signs[[u, v][n]]
      )
    ) as Ring;
  }

  function fillSlice(
    ring: Types.Point3[],
    holes: Types.Point3[][],
    axis: number,
    label: number
  ) {
    const { dimension, stride } = axes[axis];
    const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
    const [x, y] = [axes[u], axes[v]];
    const depth = ring.reduce((sum, p) => sum + p[dimension], 0) / ring.length;
    // Halfway between two slices is the higher index, as for painting.
    const slice = Math.floor(depth + 0.5 + rounding / spacing[dimension]);
    if (slice < 0 || slice >= dimensions[dimension]) return;
    // Move the contour to the slice. On a sheared grid the voxels of the next
    // slice do not lie straight above.
    const [row, column] = [x, y].map(
      ({ dimension: n }) => direction.slice(3 * n, 3 * n + 3) as Types.Point3
    );
    const up = vec3.cross([0, 0, 0], row, column);
    const lift = toVoxels(vec3.add(up, up, origin) as Types.Point3);
    const steps = (slice - depth) / lift[dimension];
    const place = (points: Types.Point3[]) =>
      flatten(
        points.map((p) => p.map((n, i) => n + steps * lift[i]) as Types.Point3),
        u,
        v
      );

    const first = [x, y].reduce(
      (sum, { stride, positions }) =>
        stride < 0 ? sum - stride * (positions.length - 1) : sum,
      slice * Math.abs(stride)
    );
    scanRing(
      place(ring),
      holes.map(place),
      x,
      y,
      [0, x.positions.length],
      [0, y.positions.length],
      (j, a, b, skip) => {
        for (let i = a; i < b; i++)
          if (!skip?.[i]) write(first + j * y.stride + i * x.stride, label);
      }
    );
  }

  function fillLayer(
    ring: Types.Point3[],
    holes: Types.Point3[][],
    label: number
  ) {
    const normal = ringNormal(ring, rounding);
    if (!normal) return;
    // A layer has the voxels that touch it on one side only. That must not be
    // up to the direction in which the ring was drawn.
    const rise = getIndexSpaceNormal(volume, normal);
    if (rise[[2, 1, 0].find((axis) => Math.abs(rise[axis]) > 1e-6)] > 0)
      vec3.negate(normal, normal);
    const planePoint = [0, 1, 2].map(
      (c) => ring.reduce((sum, p) => sum + p[c], 0) / ring.length
    ) as Types.Point3;
    const shapeOf = (polyline: Types.Point3[]) =>
      createPolylineShape({
        volume,
        planePoint,
        viewPlaneNormal: normal,
        polyline,
      });
    const outline = shapeOf(ring);
    const gaps = holes.filter((hole) => hole.length > 2).map(shapeOf);

    // The box of the ring, and how far a voxel of the layer can lie beside it.
    const reach = getVoxelThicknessAlongNormal(volume, normal) / 2;
    const centre = toVoxels(planePoint);
    const above = toVoxels(
      planePoint.map((v, c) => v + reach * normal[c]) as Types.Point3
    );
    const points = ring.map(toVoxels);
    const bounds = centre.map((value, n) => {
      const margin = Math.abs(above[n] - value) + 1e-3;
      const values = points.map((p) => p[n]);
      return [
        Math.ceil(values.reduce((a, b) => Math.min(a, b)) - margin),
        Math.floor(values.reduce((a, b) => Math.max(a, b)) + margin),
      ];
    }) as Types.BoundsIJK;

    for (const { ijk } of iterateVoxelsInShape({
      volume,
      planePoint,
      viewPlaneNormal: normal,
      depthCoverage: 'centerInside',
      bounds,
      *getShapeRuns(...line) {
        const cuts = gaps.flatMap((gap) => [...gap.getRuns(...line)]);
        cuts.sort((a, b) => a[0] - b[0]);
        for (const [first, last] of outline.getRuns(...line)) {
          let from = first;
          for (const [a, b] of cuts) {
            if (a > from) yield [from, Math.min(last, a - 1)];
            from = Math.max(from, b + 1);
          }
          yield [from, last];
        }
      },
    }))
      write(ijk[0] + dimensions[0] * (ijk[1] + dimensions[1] * ijk[2]), label);
  }

  return (ring: Types.Point3[], holes: Types.Point3[][], label: number) => {
    if (ring.length < 3) return;
    const points = ring.map(toVoxels);
    const spread = axes.map(({ dimension }) => {
      const depths = points.map((p) => p[dimension]);
      return (
        depths.reduce((a, b) => Math.max(a, b)) -
        depths.reduce((a, b) => Math.min(a, b))
      );
    });
    const flattest = spread.indexOf(Math.min(...spread));
    // Rounded coordinates must not spread a slice over two.
    if (spread[flattest] >= 0.1) fillLayer(ring, holes, label);
    else
      fillSlice(
        points,
        holes.map((hole) => hole.map(toVoxels)),
        flattest,
        label
      );
  };
}

/** Share the grid across all annotations on one volume or stack image. */
export async function createContourFiller({
  dimensions,
  origin,
  direction,
  spacing,
  scalarData,
}) {
  const imageData = createGrid({ dimensions, origin, direction, spacing });

  const scalar =
    dimensions.length === 3 &&
    scalarData.length === dimensions[0] * dimensions[1] * dimensions[2];
  // Less than a thousandth of a voxel across the whole grid is no tilt.
  const axes = scalar ? getAxes(imageData, 0.001) : undefined;

  // Leave component validation and non-scalar storage to VoxelManager.
  const manager = scalar
    ? undefined
    : (
        await import('@cornerstonejs/core/utilities/VoxelManager')
      ).default.createScalarVolumeVoxelManager({ dimensions, scalarData });

  let fillPlane: ReturnType<typeof createPlaneFiller>;

  return ({ polyline: ring, holesPolyline }: Contour, label: number) => {
    const polyline = readRing(ring);
    const rings = holesPolyline?.length ? holesPolyline.map(readRing) : [];
    if (!axes || getSharedDimensionIndex(polyline) === undefined) {
      fillPlane ??= createPlaneFiller(
        imageData,
        { dimensions, spacing, origin, direction },
        manager
          ? (offset, value) => manager.setAtIndex(offset, value)
          : (offset, value) => {
              scalarData[offset] = value;
            }
      );
      fillPlane(polyline, rings, label);
      return;
    }

    const bounds = getBoundingBoxAroundShapeWorld(polyline);
    const min = transformWorldToIndex(
      imageData,
      bounds.map((v) => v[0]) as Types.Point3
    );
    const max = transformWorldToIndex(
      imageData,
      bounds.map((v) => v[1]) as Types.Point3
    );
    const { projectedPolyline, sharedDimensionIndex: normal } =
      projectTo2D(polyline);
    fillRows(
      axes,
      normal,
      min.map((v, i) => [v, max[i]]) as Types.BoundsIJK,
      projectedPolyline,
      rings.map((hole) => projectTo2D(hole).projectedPolyline),
      scalarData,
      label
    );
  };
}
