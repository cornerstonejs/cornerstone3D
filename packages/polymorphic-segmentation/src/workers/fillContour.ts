import { createPositionCallback } from '@cornerstonejs/core/utilities/createPositionCallback';
import type { Types } from '@cornerstonejs/core';
import transformWorldToIndex from '@cornerstonejs/core/utilities/transformWorldToIndex';
import { getBoundingBoxAroundShapeWorld } from '@cornerstonejs/tools/utilities/boundingBox/getBoundingBoxAroundShape';
import containsPoint from '@cornerstonejs/tools/utilities/math/polyline/containsPoint';
import isClosed from '@cornerstonejs/tools/utilities/math/polyline/isClosed';
import getNormal3 from '@cornerstonejs/tools/utilities/math/polyline/getNormal3';
import {
  getSharedDimensionIndex,
  projectTo2D,
} from '@cornerstonejs/tools/utilities/math/polyline/projectTo2D';
import { createGrid, getAxes, type Axis } from './grid';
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

// On a rotated grid samples in an IJK row can all have different world Y.
// Bucket edges by their Y interval so a ray only tests nearby candidates.
// Scale the bucket count by total edge span to bound the number of entries
// even on heavily self-intersecting contours.
function indexRing(ring: Ring) {
  if (ring.length < 3) return () => false;
  const edges = ring.length - (isClosed(ring) ? 1 : 0);
  let low = Infinity,
    high = -Infinity,
    span = 0;
  for (let i = 0; i < edges; i++) {
    const y1 = ring[i][1],
      y2 = (ring[i + 1] ?? ring[0])[1];
    low = Math.min(low, y1, y2);
    high = Math.max(high, y1, y2);
    span += Math.abs(y2 - y1);
  }
  if (!Number.isFinite(span))
    return (x: number, y: number) => containsPoint(ring, [x, y]);
  if (low === high) return () => false;
  const count = Math.min(128, Math.ceil(((high - low) / span) * edges));
  const band = (y: number) =>
    Math.min(count - 1, Math.floor(((y - low) / (high - low)) * count));
  const buckets: number[][] = Array.from({ length: count }, () => []);
  for (let i = 0; i < edges; i++) {
    const y1 = ring[i][1],
      y2 = (ring[i + 1] ?? ring[0])[1];
    if (y1 === y2) continue;
    const end = band(Math.max(y1, y2));
    for (let j = band(Math.min(y1, y2)); j <= end; j++) buckets[j].push(i);
  }
  return (x: number, y: number) => {
    if (!(y >= low && y < high)) return false;
    const indices = buckets[band(y)];
    let inside = false;
    for (let j = 0; j < indices.length; j++) {
      const i = indices[j];
      const p = ring[i],
        q = ring[i + 1] ?? ring[0];
      if (y >= p[1] !== y >= q[1] && x <= crossingX(p[0], p[1], q[0], q[1], y))
        inside = !inside;
    }
    return inside;
  };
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

/**
 * Fills the contours of planes that no world axis is perpendicular to, such as
 * the slices of a tilted series. It works on voxel indices, where a slice of
 * the grid is flat. A contour covers the voxels nearest to its plane, one for
 * each column along the axis of the grid that is closest to the normal.
 */
function createObliqueFiller(
  imageData,
  dimensions: Types.Point3,
  spacing: Types.Point3,
  write: (offset: number, label: number) => void
) {
  const strides = [1, dimensions[0], dimensions[0] * dimensions[1]];
  const axes = strides.map(
    (stride, dimension): Axis => ({
      dimension,
      positions: Float64Array.from(
        { length: dimensions[dimension] },
        (_, i) => i
      ),
      stride,
    })
  );
  // A contour that runs through voxel centres, as 5.x traced a mask, must not
  // win or lose single voxels to its rounded coordinates.
  const tolerance = spacing.map((mm) => Math.min(ROUNDING_MM / mm, 0.05));
  const toIndex = (point: Types.Point3) =>
    (imageData.worldToIndex(point) as Types.Point3).map((value, axis) => {
      const nearest = Math.round(value);
      return Math.abs(value - nearest) <= tolerance[axis] ? nearest : value;
    }) as Types.Point3;

  return (ring: Types.Point3[], holes: Types.Point3[][], label: number) => {
    const points = ring.map(toIndex);
    const normal = getNormal3(points);
    const [d] = [0, 1, 2].sort(
      (a, b) => Math.abs(normal[b]) - Math.abs(normal[a])
    );
    // The ring is a line and has no inside.
    if (!normal[d]) return;
    const u = (d + 1) % 3;
    const v = (d + 2) % 3;
    const flatten = (p: Types.Point3): Types.Point2 => [p[u], p[v]];
    const depths = points.map((p) => p[d]);
    const mean = (axis: number) =>
      points.reduce((sum, p) => sum + p[axis], 0) / points.length;
    const centre = [mean(0), mean(1), mean(2)];
    // On a slice of the grid, rounding must not spread the voxels over two.
    const parallel =
      depths.reduce((a, b) => Math.max(a, b)) -
        depths.reduce((a, b) => Math.min(a, b)) <
      0.1;
    const slopeU = parallel ? 0 : normal[u] / normal[d];
    const slopeV = parallel ? 0 : normal[v] / normal[d];

    scanRing(
      points.map(flatten),
      holes.map((hole) => hole.map(toIndex).map(flatten)),
      axes[u],
      axes[v],
      [0, dimensions[u]],
      [0, dimensions[v]],
      (j, a, b, skip) => {
        for (let i = a; i < b; i++) {
          if (skip?.[i]) continue;
          const k = Math.round(
            centre[d] - slopeU * (i - centre[u]) - slopeV * (j - centre[v])
          );
          if (k >= 0 && k < dimensions[d])
            write(k * strides[d] + j * strides[v] + i * strides[u], label);
        }
      }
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
  const axes = scalar ? getAxes(imageData) : undefined;
  const position =
    scalar && !axes ? createPositionCallback(imageData) : undefined;

  // Leave component validation and non-scalar storage to VoxelManager.
  const manager = scalar
    ? undefined
    : (
        await import('@cornerstonejs/core/utilities/VoxelManager')
      ).default.createScalarVolumeVoxelManager({ dimensions, scalarData });

  let fillOblique: ReturnType<typeof createObliqueFiller>;

  return ({ polyline: ring, holesPolyline }: Contour, label: number) => {
    const polyline = readRing(ring);
    if (
      polyline.length > 2 &&
      getSharedDimensionIndex(polyline) === undefined
    ) {
      fillOblique ??= createObliqueFiller(
        imageData,
        dimensions,
        spacing,
        manager
          ? (offset, value) => manager.setAtIndex(offset, value)
          : (offset, value) => {
              scalarData[offset] = value;
            }
      );
      fillOblique(
        polyline,
        holesPolyline?.length ? holesPolyline.map(readRing) : [],
        label
      );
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
    const boundsIJK = min.map((v, i) => [v, max[i]]) as Types.BoundsIJK;
    const { projectedPolyline, sharedDimensionIndex: normal } =
      projectTo2D(polyline);
    const holes = holesPolyline?.length
      ? holesPolyline.map(
          (hole) => projectTo2D(readRing(hole)).projectedPolyline
        )
      : [];

    if (axes) {
      fillRows(
        axes,
        normal,
        boundsIJK,
        projectedPolyline,
        holes,
        scalarData,
        label
      );
      return;
    }

    const u = (normal + 1) % 3;
    const v = (normal + 2) % 3;
    if (manager) {
      manager.forEach(
        ({ pointIJK }) => manager.setAtIJKPoint(pointIJK, label),
        {
          imageData,
          boundsIJK,
          isInObject: (p) =>
            containsPoint(projectedPolyline, [p[u], p[v]], { holes }),
        }
      );
      return;
    }

    const outline = indexRing(projectedPolyline);
    const interiors = holes.map(indexRing);
    const [[x0, x1], [y0, y1], [z0, z1]] = boundsIJK.map(([a, b], i) => [
      Math.max(0, Math.min(a, b)),
      Math.min(dimensions[i] - 1, Math.max(a, b)),
    ]);
    const ijk = [0, 0, 0];
    for (let k = z0; k <= z1; k++) {
      ijk[2] = k;
      for (let j = y0; j <= y1; j++) {
        ijk[1] = j;
        const row = (k * dimensions[1] + j) * dimensions[0];
        columns: for (let i = x0; i <= x1; i++) {
          ijk[0] = i;
          const p = position(ijk);
          const x = p[u],
            y = p[v];
          if (!outline(x, y)) continue;
          for (const hole of interiors) if (hole(x, y)) continue columns;
          scalarData[row + i] = label;
        }
      }
    }
  };
}
