import { expose, transfer } from 'comlink';
import getAABB from '@cornerstonejs/tools/utilities/math/polyline/getAABB';
import {
  checkStandardBasis,
  rotatePoints,
} from '@cornerstonejs/tools/utilities/geometricSurfaceUtils';

// Each worker owns one module. Only native conversions need to load it.
let polySegPromise;

// Each conversion returns newly allocated arrays, independent of WASM memory.
// Explicitly shared buffers stay shared. Plain arrays still use structured clone.
function sendResult(result, ...arrays) {
  const buffers = arrays
    .map((a) => a?.buffer)
    .filter((b) => b instanceof ArrayBuffer);
  return transfer(result, [...new Set(buffers)]);
}

async function loadPolySeg() {
  const { default: PolySeg } = await import('@cornerstonejs/polyseg-wasm');
  const polySeg = new PolySeg();
  await polySeg.initialize();
  return polySeg.instance;
}

async function withPolySeg(updateProgress, convert) {
  const pending = (polySegPromise ??= loadPolySeg());
  try {
    const module = await pending;
    // Native conversions are synchronous. Don't retain the first Comlink
    // callback or send later jobs' progress to another task.
    module.updateProgress = updateProgress;
    try {
      return convert(module);
    } finally {
      module.updateProgress = undefined;
    }
  } catch (error) {
    // A failed load or a native abort must allow the next task to retry.
    if (polySegPromise === pending) {
      polySegPromise = undefined;
    }
    throw error;
  }
}

// The add-on creates blank Uint8 labelmaps. Allocate them on the worker
// only when a contour touches a grid. A supplied destination retains
// existing values, including labels in holes and outside all outlines.
function ensureDestination(grid) {
  const [nx, ny, nz] = grid.dimensions;
  grid.scalarData ??= new Uint8Array(nx * ny * nz);
  return grid;
}

/**
 * Object containing methods for converting between different representations of
 * segmentations (e.g., contour, labelmap, surface, etc.) These logics
 * are used in a webworker to avoid blocking the main thread. You can
 * search for workerManager.executeTask('polySeg', ...) to see
 * how these methods are used.
 *
 * See also the webworker docs at packages/docs/docs/concepts/cornerstone-core/web-worker.md
 * to learn more about how to use web-workers in the context of Cornerstone.
 */
const polySegConverters = {
  /**
   * Converts a contour to a surface using the PolySeg library.
   * @param {Object} args - The arguments for the conversion.
   * @param {Array} args.polylines - The polylines representing the contour.
   * @param {Array} args.numPointsArray - The number of points in each polyline.
   * @param {Function} progressCallback - Optional conversion progress callback.
   * @returns {Promise} - A promise that resolves to the converted surface.
   */
  async convertContourToSurface(args, progressCallback) {
    const result = await withPolySeg(progressCallback, (polySeg) =>
      polySeg.convertContourRoiToSurface(args.polylines, args.numPointsArray)
    );
    return sendResult(result, result.points, result.polys);
  },
  /**
   * Converts a labelmap to a surface using the specified arguments.
   * @param {Object} args - The arguments for the conversion.
   * @param {Array} args.scalarData - The scalar data of the labelmap.
   * @param {Array} args.dimensions - The dimensions of the labelmap.
   * @param {Array} args.spacing - The spacing of the labelmap.
   * @param {Array} args.direction - The direction of the labelmap.
   * @param {Array} args.origin - The origin of the labelmap.
   * @param {number} args.segmentIndex - The segment index of the labelmap.
   * @param {Function} progressCallback - The callback function for progress updates.
   * @returns {Promise} - A promise that resolves with the converted surface results.
   */
  async convertLabelmapToSurface(args, progressCallback) {
    const results = await withPolySeg(progressCallback, (polySeg) =>
      polySeg.convertLabelmapToSurface(
        args.scalarData,
        args.dimensions,
        args.spacing,
        args.direction,
        args.origin,
        [args.segmentIndex]
      )
    );
    const rotationInfo = checkStandardBasis(args.direction);
    if (!rotationInfo.isStandard) {
      results.points = rotatePoints(
        rotationInfo.rotationMatrix,
        args.origin,
        results.points
      );
    }
    return sendResult(results, results.points, results.polys);
  },
  // Process each small crop independently. Joining labels into one mesh
  // would normalize their vertices together during smoothing. Collect the
  // short progress sequences locally to avoid a message per native stage.
  async convertLabelmapBlocks({ blocks }) {
    const replies = [];
    const arrays = [];
    for (const block of blocks) {
      const progress = [];
      try {
        const surface = await polySegConverters.convertLabelmapToSurface(
          block,
          (value) => progress.push(value)
        );
        replies.push({ surface, progress });
        arrays.push(surface.points, surface.polys);
      } catch (error) {
        replies.push({ error: String(error), progress });
      }
    }
    return sendResult(replies, ...arrays);
  },
  /**
   * Converts a contour to a volume labelmap.
   * @param {Object} args - The arguments for the conversion.
   * @param {Array} args.segmentIndices - The indices of the segments.
   * @param {Array} args.scalarData - The scalar data.
   * @param {Map} args.annotationUIDsInSegmentMap - The map of annotation UIDs in segment.
   * @param {Array} args.dimensions - The dimensions of the image data.
   * @param {Array} args.origin - The origin of the image data.
   * @param {Array} args.direction - The direction of the image data.
   * @param {Array} args.spacing - The spacing of the image data.
   * @returns {Array} - The scalar data of the segmentation voxel manager.
   */
  async convertContourToVolumeLabelmap(args) {
    const { createContourFiller } = await import('./fillContour');
    const fill = await createContourFiller(ensureDestination(args));
    for (const label of args.segmentIndices) {
      for (const contour of args.annotationUIDsInSegmentMap.get(label)) {
        if (contour.polyline) {
          fill(contour, label);
        }
      }
    }
    return sendResult(args.scalarData, args.scalarData);
  },

  async convertContourToStackLabelmap(args) {
    const { createContourFiller } = await import('./fillContour');
    const { segmentationsInfo, annotationUIDsInSegmentMap, segmentIndices } =
      args;
    const fillers = new Map();
    for (const label of segmentIndices) {
      for (const contour of annotationUIDsInSegmentMap.get(label)) {
        if (!contour.polyline) {
          continue;
        }
        const id = contour.referencedImageId;
        if (!fillers.has(id)) {
          fillers.set(
            id,
            await createContourFiller(
              ensureDestination(segmentationsInfo.get(id))
            )
          );
        }
        fillers.get(id)(contour, label);
      }
    }
    return sendResult(
      segmentationsInfo,
      ...Array.from(segmentationsInfo.values(), (item) => item.scalarData)
    );
  },
  /**
   * Converts a surface to a volume labelmap.
   *
   * @param {Object} args - The arguments for the conversion.
   * @param {Array} args.points - The points defining the surface.
   * @param {Array} args.polys - The polygons defining the surface.
   * @param {Array} args.dimensions - The dimensions of the volume.
   * @param {Array} args.spacing - The spacing between voxels in the volume.
   * @param {Array} args.direction - The direction of the volume.
   * @param {Array} args.origin - The origin of the volume.
   * @param {Function} progressCallback - The callback function for reporting progress.
   * @returns {Promise} - A promise that resolves with the converted labelmap.
   */
  async convertSurfaceToVolumeLabelmap(args, progressCallback) {
    const result = await withPolySeg(progressCallback, (polySeg) =>
      polySeg.convertSurfaceToLabelmap(
        args.points,
        args.polys,
        args.dimensions,
        args.spacing,
        args.direction,
        args.origin
      )
    );
    return sendResult(result, result.data);
  },
  /**
   * Converts surfaces to a volume labelmap.
   * @param {Object} args - The arguments for the conversion.
   * @param {Map} args.segmentsInfo - A map containing information about the segments.
   * @param {Function} progressCallback - A callback function for reporting progress.
   * @returns {Uint8Array} - The resulting volume labelmap.
   */
  async convertSurfacesToVolumeLabelmap(args, progressCallback) {
    const { mergeLabelmaps } = await import('./mergeLabelmaps');
    const data = await withPolySeg(progressCallback, (polySeg) =>
      mergeLabelmaps(
        args,
        Array.from(args.segmentsInfo),
        ([segmentIndex, { points, polys }]) => ({
          ...polySeg.convertSurfaceToLabelmap(
            points,
            polys,
            args.dimensions,
            args.spacing,
            args.direction,
            args.origin
          ),
          segmentIndex,
        })
      )
    );
    return sendResult(data, data);
  },
  getSurfacesAABBs({ surfacesInfo }) {
    const aabbs = new Map();
    for (const { points, id } of surfacesInfo) {
      const aabb = getAABB(points, { numDimensions: 3 });
      aabbs.set(id, aabb);
    }
    return aabbs;
  },
  /**
   * Cuts the surfaces with the first plane of each slice. The planes of one
   * normal are cut in one pass over the triangles of each surface
   * (`cutSurfaceWithParallelPlanes`), so the cost grows with the number of
   * triangles and not with the number of planes times the triangles.
   *
   * Each view keeps its own plane groups and slice numbers. The views
   * share the mesh, bounds, and coincident point index. Return all results
   * together, or await every update when a slice callback is supplied.
   *
   * @param {Object} options - The options object.
   * @param {Array} [options.planesInfo] - One set of planes for a single view.
   * @param {Array} [options.planesByView] - A set of planes for each view.
   * @param {Array} options.surfacesInfo - The information about the surfaces.
   * @param {Map} options.surfacesAABB - The bounding box of each surface by
   * its id; a surface whose box no plane crosses is not read.
   * @param {Function} progressCallback - The callback function for progress updates.
   * @param {Function} updateCacheCallback - The callback function for updating the cache.
   */
  async cutSurfacesIntoPlanes(
    {
      planesInfo,
      planesByView = [planesInfo],
      surfacesInfo,
      surfacesAABB = new Map(),
    },
    progressCallback,
    updateCacheCallback
  ) {
    const cuts = planesByView.map(() => new Map());
    const groups = planesByView.flatMap((planes, view) =>
      groupPlanesByNormal(planes).map((group) => ({ ...group, view }))
    );
    const steps = groups.length * surfacesInfo.length;
    const idsByMesh = groups.length > 1 ? new Map() : undefined;
    let step = 0;
    let reported = 0;

    for (const { normal, offsets, sliceIndices, view } of groups) {
      const resultsBySlice = cuts[view];
      for (const { points, polys, id, segmentIndex } of surfacesInfo) {
        step++;

        try {
          let aabb = surfacesAABB.get(id);
          if (!aabb) {
            aabb = getAABB(points, { numDimensions: 3 });
            surfacesAABB.set(id, aabb);
          }

          if (!isAnyOffsetInBox(normal, offsets, aabb)) {
            continue;
          }

          let pointIds = idsByMesh?.get(points);
          if (!pointIds) {
            pointIds = getPointIdsByPosition(points);
            idsByMesh?.set(points, pointIds);
          }
          cutSurfaceWithParallelPlanes(
            points,
            polys,
            normal,
            offsets,
            pointIds
          ).forEach((result, planeIndex) => {
            const sliceIndex = sliceIndices[planeIndex];

            if (!resultsBySlice.has(sliceIndex)) {
              resultsBySlice.set(sliceIndex, new Map());
            }
            resultsBySlice
              .get(sliceIndex)
              .set(segmentIndex, { ...result, segmentIndex });
          });
        } catch (e) {
          // The logger brings in DICOM parsing. Keep it off the startup path.
          const { polySegLog } = await import(
            '@cornerstonejs/core/utilities/logger'
          );
          polySegLog
            .getLogger('workers.polySegConverters')
            .warn('Error during clipping', e);
        }

        if (step / steps - reported >= 0.05 || step === steps) {
          reported = step / steps;
          progressCallback({ progress: reported });
        }
      }
    }

    if (!updateCacheCallback) {
      const buffers = new Set();
      for (const slices of cuts) {
        for (const results of slices.values()) {
          for (const result of results.values()) {
            buffers.add(result.points.buffer);
            result.lines = new Uint32Array(result.lines);
            buffers.add(result.lines.buffer);
          }
        }
      }
      return transfer({ cuts, surfacesAABB }, [...buffers]);
    }

    const cacheUpdates = [];
    cuts[0].forEach((polyDataResults, sliceIndex) => {
      const arrays = Array.from(
        polyDataResults.values(),
        (contour) => contour.points
      );
      cacheUpdates.push(
        updateCacheCallback(
          sendResult({ sliceIndex, polyDataResults }, ...arrays)
        )
      );
    });

    await Promise.allSettled(cacheUpdates);
  },
};

/**
 * The first plane of each slice, in groups of one normal: the offset of each
 * plane along the normal, in ascending order, and the slice of each offset.
 * The slices of a volume share one normal; the images of a stack may not.
 *
 * @param {Array} planesInfo - The planes of each slice.
 * @returns {Array} The groups `{ normal, offsets, sliceIndices }`.
 */
function groupPlanesByNormal(planesInfo) {
  const groups = new Map();

  for (const { sliceIndex, planes } of planesInfo) {
    const { origin, normal } = planes[0];
    const length = Math.hypot(normal[0], normal[1], normal[2]);
    const unit = [normal[0] / length, normal[1] / length, normal[2] / length];
    const key = unit.map((value) => Math.round(value * 1e6)).join(',');

    if (!groups.has(key)) {
      groups.set(key, { normal: unit, planes: [] });
    }
    groups.get(key).planes.push({
      sliceIndex,
      offset: unit[0] * origin[0] + unit[1] * origin[1] + unit[2] * origin[2],
    });
  }

  return [...groups.values()].map(({ normal, planes }) => {
    planes.sort((a, b) => a.offset - b.offset);

    return {
      normal,
      offsets: Float64Array.from(planes, ({ offset }) => offset),
      sliceIndices: planes.map(({ sliceIndex }) => sliceIndex),
    };
  });
}

/**
 * Whether a plane of the offsets crosses a box, from the projection of its
 * corners on the normal.
 */
function isAnyOffsetInBox(
  normal,
  offsets,
  { minX, minY, minZ, maxX, maxY, maxZ }
) {
  const center =
    normal[0] * (minX + maxX) * 0.5 +
    normal[1] * (minY + maxY) * 0.5 +
    normal[2] * (minZ + maxZ) * 0.5;
  const radius =
    Math.abs(normal[0]) * (maxX - minX) * 0.5 +
    Math.abs(normal[1]) * (maxY - minY) * 0.5 +
    Math.abs(normal[2]) * (maxZ - minZ) * 0.5;
  const first = firstOffsetAbove(offsets, center - radius - 1e-9);

  return first < offsets.length && offsets[first] <= center + radius;
}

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
 * @param {number[]} points - The points of the surface, x y z after one
 * another.
 * @param {number[]} polys - The polygons of the surface as a cell array.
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

expose(polySegConverters);
