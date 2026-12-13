import type { Types, VolumeViewport3D } from '@cornerstonejs/core';
import { cache, displaySetRegistry, utilities } from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';

import { computeSurfaceFromLabelmapSegmentation } from './surfaceComputationStrategies';
import { createAndCacheSurfacesFromRaw } from './createAndCacheSurfacesFromRaw';

const {
  utilities: {
    segmentation: { getUniqueSegmentIndices },
  },
  segmentation: {
    state: { getViewportsWithSegmentation, getSegmentation },
    triggerSegmentationEvents: { triggerSegmentationModified },
  },
  Enums: { SegmentationRepresentations },
} = cornerstoneTools;

const cs3dLogger = utilities.logger.polySegLog.getLogger(
  'Surface.updateSurfaceData'
);

const updates = new Map<string, { promise: Promise<void>; rerun: boolean }>();

/**
 * Updates the surfaces of a segmentation from its labelmap.
 *
 * Only one update runs for a segmentation at a time. A call while an update
 * runs does not start a second conversion: it asks the running update for one
 * more pass, which reads the latest labelmap, and it gets the promise of that
 * update. So conversions do not pile up during a paint, and an older result
 * never replaces a newer one.
 */
export function updateSurfaceData(segmentationId: string): Promise<void> {
  const running = updates.get(segmentationId);
  if (running) {
    running.rerun = true;
    return running.promise;
  }

  const update = { promise: undefined as Promise<void>, rerun: false };
  update.promise = (async () => {
    try {
      do {
        update.rerun = false;
        try {
          await updateSurfaceDataOnce(segmentationId);
        } catch (error) {
          // A newer labelmap is waiting, so its pass replaces this failed one.
          if (!update.rerun) {
            throw error;
          }
          cs3dLogger.warn(error);
        }
      } while (update.rerun);
    } finally {
      updates.delete(segmentationId);
    }
  })();
  updates.set(segmentationId, update);
  return update.promise;
}

/** Remove every instance, including panes with the same ID in different engines. */
function removeSurface(geometryId: string, viewports: Types.IViewport[]): void {
  for (const viewport of viewports) {
    if (viewport.type !== 'volume3d') {
      continue;
    }
    const actors = (viewport as VolumeViewport3D).getActors();
    if (actors.some((actor) => actor.referencedId === geometryId)) {
      viewport.removeDisplaySet(geometryId);
      viewport.render();
    }
  }
  displaySetRegistry.remove(geometryId);
  if (cache.getGeometry(geometryId)) {
    cache.removeGeometryLoadObject(geometryId);
  }
}

/**
 * One pass of `updateSurfaceData`: converts the segments of the labelmap,
 * takes the surfaces of the segments that it no longer has away, and gives
 * the others their new points and polys. A segment that the labelmap lost
 * while the pass converted gets no geometry again, and a new segment without
 * voxels gets none: an empty surface is not cached. The geometry id of a new
 * segment goes into the geometry map once its surface is cached, so a surface
 * that fails to be cached leaves no id of a missing geometry. The pass waits
 * for the surfaces that it caches before it fires SEGMENTATION_MODIFIED.
 */
async function updateSurfaceDataOnce(segmentationId: string) {
  const current = cornerstoneTools.utilities.captureRevision({
    segmentationId,
  });
  const surfaces = await computeSurfaceFromLabelmapSegmentation(segmentationId);
  if (!surfaces || !current()) {
    return;
  }

  const previous =
    getSegmentation(segmentationId)?.representationData.Surface?.geometryIds;
  if (!previous) {
    return;
  }
  const indices = new Set(getUniqueSegmentIndices(segmentationId));
  const occupied = surfaces.filter(
    ({ data, segmentIndex }) => indices.has(segmentIndex) && data.points?.length
  );
  const newSurfaces = occupied.filter(({ segmentIndex }) => {
    const id = previous.get(segmentIndex);
    return !id || !cache.getGeometry(id);
  });

  // A geometry belongs to the segmentation. Convert each new segment once,
  // regardless of how many views currently show it.
  const created = newSurfaces.length
    ? await createAndCacheSurfacesFromRaw(
        segmentationId,
        newSurfaces,
        {
          segmentationId,
          viewport: getViewportsWithSegmentation(segmentationId)[0],
          isCurrent: current,
        },
        SegmentationRepresentations.Labelmap
      )
    : undefined;
  const geometryIds =
    getSegmentation(segmentationId)?.representationData.Surface?.geometryIds;
  if (!current() || !geometryIds) {
    created?.geometryIds.forEach((id) => removeSurface(id, []));
    return;
  }

  const viewports = getViewportsWithSegmentation(segmentationId);
  for (const [index, id] of geometryIds) {
    if (!indices.has(index)) {
      geometryIds.delete(index);
      removeSurface(id, viewports);
    }
  }
  for (const { segmentIndex, data } of occupied) {
    const newId = created?.geometryIds.get(segmentIndex);
    if (newId) {
      geometryIds.set(segmentIndex, newId);
      continue;
    }
    const id = geometryIds.get(segmentIndex);
    const surface = id && (cache.getGeometry(id)?.data as Types.ISurface);
    if (surface) {
      surface.points = data.points;
      surface.polys = data.polys;
    }
  }
  triggerSegmentationModified(segmentationId);
}
