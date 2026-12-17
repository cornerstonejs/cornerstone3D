import {
  cutSurfaceWithParallelPlanes,
  firstOffsetAbove,
  getPointIdsByPosition,
} from '@cornerstonejs/tools/utilities/math/polyline/cutSurfaceWithParallelPlanes';
import { expose, transfer } from 'comlink';
import { labelArray } from './labelArray';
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
    // Another waiter may have invalidated this instance after the shared
    // load resolved. Only retry a conversion that has not started yet.
    if (pending !== polySegPromise) return withPolySeg(updateProgress, convert);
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
    throw error instanceof Error
      ? error
      : new Error('Native PolySeg conversion failed: ' + error);
  }
}

// Allocate blank labelmaps on the worker
// only when a contour touches a grid. A supplied destination retains
// existing values, including labels in holes and outside all outlines.
function ensureDestination(grid, ArrayType) {
  const [nx, ny, nz] = grid.dimensions;
  grid.scalarData ??= new ArrayType(nx * ny * nz);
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
    // Older native launchers signal no isosurface with two absent fields.
    if (results.points == null && results.polys == null) {
      results.points = new Float32Array();
      results.polys = new Uint32Array();
    }
    if (!results.points || !results.polys)
      throw new Error('Incomplete labelmap surface');
    const rotationInfo = checkStandardBasis(Array.from(args.direction));
    if (results.points.length && !rotationInfo.isStandard) {
      results.points = rotatePoints(
        rotationInfo.rotationMatrix,
        args.origin,
        results.points,
        new Float64Array(results.points.length)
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
    const fill = await createContourFiller(
      ensureDestination(args, labelArray(args.segmentIndices))
    );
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
    const ArrayType = labelArray(segmentIndices);
    const fillers = new Map();
    for (const label of segmentIndices) {
      for (const contour of annotationUIDsInSegmentMap.get(label)) {
        if (!contour.polyline) {
          continue;
        }
        const id =
          contour.referencedImageId ??
          (segmentationsInfo.size === 1
            ? segmentationsInfo.keys().next().value
            : undefined);
        if (!segmentationsInfo.has(id)) {
          throw new Error(
            'Contour has no matching reference image in the target grid'
          );
        }
        if (!fillers.has(id)) {
          fillers.set(
            id,
            await createContourFiller(
              ensureDestination(segmentationsInfo.get(id), ArrayType)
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
   * @returns {Uint8Array | Uint16Array} - The resulting volume labelmap.
   */
  async convertSurfacesToVolumeLabelmap(args, progressCallback) {
    const { createLabelmapMerger } = await import('./mergeLabelmaps');
    const frames = args.segmentationsInfo;
    const grids = frames ? Array.from(frames.values()) : [args];
    const ArrayType = labelArray(args.segmentsInfo.keys());
    const targets = grids.map((grid) => createLabelmapMerger(grid, ArrayType));
    const { dimensions, spacing, direction, origin } = grids[0];
    let failed = 0;
    // Consume one native grid before asking for another. The first requested
    // segment wins overlaps. A failed WASM instance is replaced on the next call.
    const entries = Array.from(args.segmentsInfo);
    for (let i = entries.length - 1; i >= 0; i--) {
      const [segmentIndex, { points, polys }] = entries[i];
      try {
        await withPolySeg(progressCallback, (polySeg) => {
          // The native rasterizer supplies its own physical grid. Project
          // it into each independent target frame before converting again.
          const mask = polySeg.convertSurfaceToLabelmap(
            points,
            polys,
            dimensions,
            spacing,
            direction,
            origin
          );
          const source = { ...mask, segmentIndex };
          for (const target of targets) target.project(source);
        });
      } catch (error) {
        await progressCallback?.(100, segmentIndex, String(error));
        if (++failed === entries.length || !progressCallback) throw error;
      }
    }
    if (frames) {
      const arrays = targets.map(
        ({ output }, i) => (grids[i].scalarData = output)
      );
      return sendResult(frames, ...arrays);
    }
    return sendResult(targets[0].output, targets[0].output);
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
    let failed = 0;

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
        } catch (error) {
          await progressCallback?.({
            progress: step / steps,
            segmentIndex,
            error: String(error),
          });
          if (++failed === steps || !progressCallback) throw error;
        } finally {
          if (step / steps - reported >= 0.05 || step === steps) {
            reported = step / steps;
            progressCallback?.({ progress: reported });
          }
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

    const results = await Promise.allSettled(cacheUpdates);
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) throw failure.reason;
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

expose(polySegConverters);
