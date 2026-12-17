import { createPositionCallback } from '@cornerstonejs/core/utilities/createPositionCallback';
import type { Types } from '@cornerstonejs/core';
import transformWorldToIndex from '@cornerstonejs/core/utilities/transformWorldToIndex';
import { getBoundingBoxAroundShapeWorld } from '@cornerstonejs/tools/utilities/boundingBox/getBoundingBoxAroundShape';
import containsPoint from '@cornerstonejs/tools/utilities/math/polyline/containsPoint';
import isClosed from '@cornerstonejs/tools/utilities/math/polyline/isClosed';
import { projectTo2D } from '@cornerstonejs/tools/utilities/math/polyline/projectTo2D';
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
  const [first, end] = ranges[(normal + 1) % 3];
  const [top, bottom] = ranges[(normal + 2) % 3];
  const [near, far] = ranges[normal];
  if (first >= end || top >= bottom || near >= far) {
    return;
  }

  const outline = crossings(ring, x, y, top, bottom);
  const interiors = holes.map((hole) => crossings(hole, x, y, top, bottom));
  // Holes form a union. Leave existing labels inside them untouched.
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
    spans(outline[j], first, end, (a, b) => {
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

  return ({ polyline: ring, holesPolyline }: Contour, label: number) => {
    const polyline = readRing(ring);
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
