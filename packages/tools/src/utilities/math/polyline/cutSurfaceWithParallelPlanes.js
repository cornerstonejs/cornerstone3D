/** The index of the first offset above a value, or the number of offsets. */
function firstOffsetAbove(offsets, value) {
  let low = 0;
  let high = offsets.length;

  while (low < high) {
    const middle = (low + high) >> 1;

    if (offsets[middle] > value) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }

  return low;
}

/**
 * Cuts a closed surface with parallel planes in one pass over its polygons.
 *
 * The points of the surface at one position count as one point, as a
 * surface may repeat a point under another id (where its strips meet), so
 * the cut of each triangle meets the cut of the next one at the same edge.
 * Each polygon is split into a fan of triangles. A triangle meets the planes
 * whose offset lies above its lowest vertex and at or below its highest one;
 * a vertex at the offset of a plane counts as above it, so each crossing lies
 * on two edges and adjacent triangles meet at the same edge points. On each
 * plane the segments are chained by their edges into polylines, in the form
 * of `vtkContourLoopExtraction`: a cell array `[count, ids...]` where a
 * closed loop repeats its first point id.
 *
 * @param {ArrayLike<number>} points - The points of the surface, x y z after one
 * another.
 * @param {ArrayLike<number>} polys - The polygons of the surface as a cell array.
 * @param {number[]} normal - The unit normal of the planes.
 * @param {Float64Array} offsets - The offsets of the planes along the normal,
 * in ascending order.
 * @param {Int32Array} pointIds - First occurrence of each point position.
 * @returns {Map} The contours on each plane that the surface crosses, by the
 * index of the plane: `{ points, lines, numberOfCells }`.
 */
function cutSurfaceWithParallelPlanes(
  points,
  polys,
  normal,
  offsets,
  pointIds
) {
  const numberOfPoints = points.length / 3;
  if (!Number.isInteger(numberOfPoints)) {
    throw new RangeError('Surface coordinates must be XYZ triples');
  }
  const distances = new Float64Array(numberOfPoints);
  // A vertex is shared by several triangles. Find the first strictly
  // greater plane once, preserving equality on the upper side of a cut.
  const firstAbove = new Uint32Array(numberOfPoints);
  const last = offsets.length - 1;
  const inverseStep = last / (offsets[last] - offsets[0]);

  for (let i = 0; i < numberOfPoints; i++) {
    distances[i] =
      normal[0] * points[3 * i] +
      normal[1] * points[3 * i + 1] +
      normal[2] * points[3 * i + 2];
    // Repeated positions can differ below float precision. Use the first
    // occurrence even when the source is a JS array of doubles.
    const id = pointIds[i];
    if (id !== i) {
      firstAbove[i] = firstAbove[id];
      continue;
    }
    // Uniform stacks have a direct index. Always verify against the
    // original plane offsets, including duplicates and rounding near a
    // boundary, before falling back to the general binary search.
    const value = distances[i];
    if (!Number.isFinite(value))
      throw new RangeError('Invalid surface coordinate');
    if (value < offsets[0]) {
      firstAbove[i] = 0;
    } else if (value >= offsets[last]) {
      firstAbove[i] = offsets.length;
    } else {
      const index = Math.floor((value - offsets[0]) * inverseStep);
      firstAbove[i] =
        offsets[index] <= value && value < offsets[index + 1]
          ? index + 1
          : firstOffsetAbove(offsets, value);
    }
  }

  const edgeKey = (u, v) =>
    u < v ? u * numberOfPoints + v : v * numberOfPoints + u;
  const segmentsByPlane = new Array(offsets.length);
  const touched = [];

  function addTriangle(idxA, idxB, idxC) {
    const pa = firstAbove[idxA],
      pb = firstAbove[idxB],
      pc = firstAbove[idxC];
    if (pa === undefined || pb === undefined || pc === undefined) {
      throw new RangeError('Invalid surface point index');
    }
    // All three vertices lie between the same planes. Only look up
    // the shared edge IDs for triangles that cross a plane.
    if (pa === pb && pb === pc) return;
    const a = pointIds[idxA],
      b = pointIds[idxB],
      c = pointIds[idxC];

    if (a === b || b === c || a === c) {
      return;
    }

    const end = Math.max(pa, pb, pc);
    for (let plane = Math.min(pa, pb, pc); plane < end; plane++) {
      const belowA = pa <= plane;
      const belowB = pb <= plane;
      const belowC = pc <= plane;
      let segments = segmentsByPlane[plane];

      if (!segments) {
        segments = [];
        segmentsByPlane[plane] = segments;
        touched.push(plane);
      }

      if (belowA !== belowB) {
        segments.push(
          edgeKey(a, b),
          belowB !== belowC ? edgeKey(b, c) : edgeKey(c, a)
        );
      } else {
        segments.push(edgeKey(b, c), edgeKey(c, a));
      }
    }
  }

  // The two surface converters emit triangles. A constant stride is
  // much cheaper here. Continue with the polygon fan for general inputs.
  let cell = 0;
  for (; cell < polys.length && polys[cell] === 3; cell += 4) {
    addTriangle(polys[cell + 1], polys[cell + 2], polys[cell + 3]);
  }
  for (; cell < polys.length; cell += polys[cell] + 1) {
    const count = polys[cell];
    if (!Number.isInteger(count) || count < 3 || count >= polys.length - cell) {
      throw new RangeError('Invalid surface polygon length');
    }
    for (let corner = 2; corner < polys[cell]; corner++) {
      addTriangle(
        polys[cell + 1],
        polys[cell + corner],
        polys[cell + corner + 1]
      );
    }
  }
  const contours = new Map();
  if (!touched.length) return contours;
  // Reuse scratch storage across the slices. Each returned coordinate
  // buffer is still independent and transferable to the main thread.
  let maxSize = 0;
  for (const plane of touched)
    maxSize = Math.max(maxSize, segmentsByPlane[plane].length);
  const scratch = {
    slots: new Uint32Array(tableSize(maxSize)),
    edgeIds: new Uint32Array(maxSize),
    second: new Uint32Array(maxSize),
    pointIds: new Uint32Array(maxSize),
    visited: new Uint8Array(maxSize / 2),
  };
  touched.forEach((plane) => {
    const segments = segmentsByPlane[plane];
    contours.set(
      plane,
      chainSegments(
        segments,
        points,
        distances,
        offsets[plane],
        numberOfPoints,
        scratch
      )
    );
  });

  return contours;
}

// Power-of-two capacity at no more than half occupancy for linear probing.
function tableSize(count) {
  let size = 1;
  while (size < count * 2) size *= 2;
  return size;
}

/**
 * The id of each point of a surface as the first point at its position (to
 * float precision), from a hash table of the bits of its coordinates.
 */
function getPointIdsByPosition(points) {
  const numberOfPoints = points.length / 3;
  const pointIds = new Int32Array(numberOfPoints);
  const xyz =
    points instanceof Float32Array ? points : Float32Array.from(points);
  const bits = new Uint32Array(xyz.buffer, xyz.byteOffset, xyz.length);
  const size = tableSize(numberOfPoints);

  const table = new Int32Array(size).fill(-1);
  const mask = size - 1;

  for (let i = 0; i < numberOfPoints; i++) {
    const x = bits[3 * i];
    const y = bits[3 * i + 1];
    const z = bits[3 * i + 2];
    // Grid-aligned values often have identical low mantissa bits. Fold
    // exponent and high bits into the index before linear probing.
    let hash =
      Math.imul(x, 0x9e3779b1) ^
      Math.imul(y, 0x85ebca77) ^
      Math.imul(z, 0xc2b2ae3d);
    hash = Math.imul(hash ^ (hash >>> 16), 0x7feb352d);
    let slot = (hash ^ (hash >>> 15)) & mask;

    while (true) {
      const id = table[slot];

      if (id === -1) {
        table[slot] = i;
        pointIds[i] = i;
        break;
      }

      if (
        bits[3 * id] === x &&
        bits[3 * id + 1] === y &&
        bits[3 * id + 2] === z
      ) {
        pointIds[i] = id;
        break;
      }

      slot = (slot + 1) & mask;
    }
  }

  return pointIds;
}

/**
 * Chains the segments of one plane into polylines. Each segment is given by
 * the keys of its two crossed edges, one after the other in `segments`; the
 * key of an edge is `u * numberOfPoints + v` for its points u < v. Each
 * crossed edge gives one point, at the offset of the plane along it.
 */
function chainSegments(
  segments,
  points,
  distances,
  offset,
  numberOfPoints,
  scratch
) {
  const numberOfSegments = segments.length / 2;
  // Each crossed edge is a point. Keep its first occurrence as its ID.
  // Preserve the first two incident segments in input order, including at
  // non-manifold edges. Store indexes plus one so zero means absent.
  const size = tableSize(segments.length);
  const mask = size - 1;
  const { slots, edgeIds, second, pointIds, visited } = scratch;
  slots.fill(0, 0, size);
  second.fill(0, 0, segments.length);
  pointIds.fill(0, 0, segments.length);
  visited.fill(0, 0, numberOfSegments);
  let edgeCount = 0;
  for (let i = 0; i < segments.length; ++i) {
    const key = segments[i];
    // Edge keys can be larger than a 32-bit integer. Fold the high
    // bits into the hash and compare the entire key on collisions.
    const hash = Math.imul(key ^ Math.floor(key / 0x100000000), 0x9e3779b1);
    let pos = (hash ^ (hash >>> 16)) & mask;
    while (slots[pos] && segments[slots[pos] - 1] !== key)
      pos = (pos + 1) & mask;
    if (!slots[pos]) {
      slots[pos] = i + 1;
      edgeIds[i] = i;
      edgeCount++;
    } else {
      const id = slots[pos] - 1;
      edgeIds[i] = id;
      if (!second[id]) second[id] = (i >> 1) + 1;
    }
  }

  const outputPoints = new Float32Array(3 * edgeCount);
  let nextPoint = 0;
  const pointIdOf = (id) => {
    if (pointIds[id]) return pointIds[id] - 1;
    const key = segments[id];
    const u = Math.floor(key / numberOfPoints);
    const v = key - u * numberOfPoints;
    const t = (offset - distances[u]) / (distances[v] - distances[u]);
    const point = nextPoint++;
    pointIds[id] = point + 1;
    for (let k = 0; k < 3; ++k) {
      const value = points[3 * u + k];
      outputPoints[3 * point + k] = value + t * (points[3 * v + k] - value);
    }
    return point;
  };

  const nextSegmentAt = (id) => {
    const first = id >> 1;
    if (!visited[first]) return first;
    const other = second[id] - 1;
    return other >= 0 && !visited[other] ? other : undefined;
  };
  const walk = (startSegment, startKey) => {
    const keys = [startKey];
    let segment = startSegment;
    let key = startKey;

    while (segment !== undefined) {
      visited[segment] = 1;
      key =
        edgeIds[2 * segment] === key
          ? edgeIds[2 * segment + 1]
          : edgeIds[2 * segment];
      keys.push(key);
      segment = nextSegmentAt(key);
    }

    return keys;
  };

  const lines = [];
  let numberOfCells = 0;

  for (let segment = 0; segment < numberOfSegments; segment++) {
    if (visited[segment]) {
      continue;
    }

    const startKey = edgeIds[2 * segment];
    const forward = walk(segment, startKey);
    const closed = forward[forward.length - 1] === startKey;
    const before = closed ? null : walk(nextSegmentAt(startKey), startKey);
    lines.push(forward.length + (before ? before.length - 1 : 0));
    if (before) {
      for (let i = before.length - 1; i > 0; --i)
        lines.push(pointIdOf(before[i]));
    }
    for (let j = 0; j < forward.length; j++) lines.push(pointIdOf(forward[j]));
    numberOfCells++;
  }

  return {
    points: outputPoints,
    lines,
    numberOfCells,
  };
}

/**
 * The plane at which a surface is cut for a slice: midway between the two
 * clipping planes of the slice (`utilities.getSlicesClippingPlanes` of the
 * core), with the unit normal of the first. A slice given by one plane is cut
 * at that plane. The cut lines of a surface and its contour annotations both
 * take this plane for the slice on display, so the two ways draw the same
 * lines, also where the plane meets vertices of the surface.
 *
 * @param {Array} planes - The planes of the slice, `{ normal, origin }`.
 * @returns {{ normal: number[], offset: number }} The unit normal, and the
 * offset of the plane along it.
 */
function getSliceCutPlane(planes) {
  const [{ normal, origin: a }, { origin: b } = planes[0]] = planes;
  const length = Math.hypot(normal[0], normal[1], normal[2]);
  const unit = [normal[0] / length, normal[1] / length, normal[2] / length];

  return {
    normal: unit,
    offset:
      unit[0] * (a[0] + b[0]) * 0.5 +
      unit[1] * (a[1] + b[1]) * 0.5 +
      unit[2] * (a[2] + b[2]) * 0.5,
  };
}

export {
  cutSurfaceWithParallelPlanes,
  firstOffsetAbove,
  getPointIdsByPosition,
  getSliceCutPlane,
};
