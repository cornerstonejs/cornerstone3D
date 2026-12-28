// The mask that a contour must give on any grid, worked out in patient
// coordinates. It shares no code or method with the filler: it takes the plane
// from the test, looks at every voxel, and adds up angles.

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => a.map((v, i) => v - b[i]);
const move = (p, v, t) => p.map((x, i) => x + t * v[i]);
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a) => a.map((v) => v / Math.sqrt(dot(a, a)));

/** The step to the next voxel along each axis of the grid, in millimetres. */
const stepsOf = ({ direction, spacing }) =>
  [0, 1, 2].map((d) => [0, 1, 2].map((c) => direction[3 * d + c] * spacing[d]));

export const centreOf = (grid, index) =>
  stepsOf(grid).reduce((p, step, d) => move(p, step, index[d]), grid.origin);

/** The offset of the voxel that holds a point, which can be none. */
export function voxelAt(grid, point) {
  const [a, b, c] = stepsOf(grid);
  const size = dot(a, cross(b, c));
  const from = sub(point, grid.origin);
  const [i, j, k] = [cross(b, c), cross(c, a), cross(a, b)].map((across) =>
    Math.round(dot(from, across) / size)
  );
  const [nx, ny, nz] = grid.dimensions;
  return i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz
    ? i + nx * (j + ny * k)
    : undefined;
}

/** How deep a voxel is, seen along the normal of a plane. */
export const thicknessOf = (grid, normal) =>
  stepsOf(grid).reduce((sum, s) => sum + Math.abs(dot(s, unit(normal))), 0);

export function volumeOfVoxel(grid) {
  const [a, b, c] = stepsOf(grid);
  return Math.abs(dot(a, cross(b, c)));
}

/** Whether a flat ring runs around a point, and how near it comes. */
function winding(ring, x, y) {
  let angle = 0;
  let nearest = Infinity;
  let [ax, ay] = [ring.at(-1)[0] - x, ring.at(-1)[1] - y];
  for (const [u, v] of ring) {
    const [bx, by] = [u - x, v - y];
    angle += Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
    const [ex, ey] = [bx - ax, by - ay];
    const length = ex * ex + ey * ey;
    const t = length && Math.min(1, Math.max(0, -(ax * ex + ay * ey) / length));
    nearest = Math.min(nearest, Math.hypot(ax + t * ex, ay + t * ey));
    [ax, ay] = [bx, by];
  }
  return { isInside: Math.round(angle / (2 * Math.PI)) % 2 !== 0, nearest };
}

/** Looks along the normal at a contour: tells if a point lies over it, and how
 * far it is from an edge. */
export function lookAt({ polyline, holesPolyline = [] }, normal) {
  const n = unit(normal);
  const right = unit(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  const up = cross(n, right);
  const flat = (p) => [
    dot(sub(p, polyline[0]), right),
    dot(sub(p, polyline[0]), up),
  ];
  const [outline, ...holes] = [polyline, ...holesPolyline].map((r) =>
    r.map(flat)
  );
  return (point) => {
    const [x, y] = flat(point);
    const own = winding(outline, x, y);
    const others = holes.map((hole) => winding(hole, x, y));
    return {
      isInside: own.isInside && !others.some((hole) => hole.isInside),
      distance: Math.min(own.nearest, ...others.map((hole) => hole.nearest)),
    };
  };
}

/**
 * The voxels of one layer on the plane of a contour: the plane goes through
 * their box, and their centre lies over the region.
 *
 * @param contour - `polyline` and `holesPolyline`, in patient coordinates.
 * @param normal - The normal of their plane.
 * @param slack - How close to an edge, in millimetres, a voxel is a close call
 * that rounding can decide. So is one within 0.0001 mm of the end of the layer.
 * @returns The offsets of the voxels, and those of the close calls.
 */
export function layerOf(grid, contour, normal, slack = 0.005) {
  const n = unit(normal);
  const half = thicknessOf(grid, n) / 2;
  const [nx, ny, nz] = grid.dimensions;
  const start = dot(n, sub(grid.origin, contour.polyline[0]));
  const rise = stepsOf(grid).map((step) => dot(n, step));
  const locate = lookAt(contour, n);
  const voxels = [];
  const close = [];
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const depth = start + i * rise[0] + j * rise[1] + k * rise[2];
        const margin = half - Math.abs(depth);
        if (margin < -1e-4) continue;
        const { isInside, distance } = locate(centreOf(grid, [i, j, k]));
        const offset = i + nx * (j + ny * k);
        if (isInside && margin > 0) voxels.push(offset);
        if (distance < slack || (isInside && Math.abs(margin) < 1e-4))
          close.push(offset);
      }
  return { voxels, close };
}

/** The offsets that a mask has and the layer has not, or the other way round. */
export function differences(filled, { voxels, close }) {
  const [a, b, either] = [filled, voxels, close].map((list) => new Set(list));
  return [...a.symmetricDifference(b)].filter((n) => !either.has(n));
}

/** The area of a simple ring on a plane, in mm2. */
export const areaOf = (ring, normal) =>
  Math.abs(
    ring.reduce(
      (sum, p, i) =>
        sum +
        dot(
          unit(normal),
          cross(sub(p, ring[0]), sub(ring[(i + 1) % ring.length], ring[0]))
        ) /
          2,
      0
    )
  );
