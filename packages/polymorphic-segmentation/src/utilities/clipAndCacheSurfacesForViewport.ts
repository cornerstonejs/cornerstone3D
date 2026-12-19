import type { Types } from '@cornerstonejs/core';
import {
  Enums,
  getWebWorkerManager,
  eventTarget,
  triggerEvent,
} from '@cornerstonejs/core';

import { Enums as ToolsEnums, utilities } from '@cornerstonejs/tools';
import { registerPolySegWorker } from '../registerPolySegWorker';
import { runPolySegTask } from './runPolySegTask';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const workerManager = getWebWorkerManager();

const { WorkerTypes } = ToolsEnums;
const { pointToString } = utilities;

/**
 * Surfaces info for clipping
 */
export type SurfacesInfo = {
  id: string;
  points: Types.SurfaceData['points'];
  polys: Types.SurfaceData['polys'];
  segmentIndex: number;
};

/**
 * The result of the surface clipping
 */
export type SurfaceClipResult = {
  points: number[];
  lines: number[];
  numberOfCells: number;
  /** The slice of the viewport whose plane gave the contours. */
  sliceIndex?: number;
};

export type PolyDataClipCacheType = Map<number, Map<string, SurfaceClipResult>>;

/**
 * The bounding box of a surface by the array of its points, the one input of
 * the box. A surface whose points are another array, as after an update of
 * the surface, gets a new box. The key is weak: the cache keeps no array of a
 * surface that is gone.
 */
const surfacesAABBCache = new WeakMap<SurfacesInfo['points'], unknown>();

const triggerWorkerProgress = (
  eventTarget,
  progress,
  id?: number,
  error?: string
) => {
  triggerEvent(eventTarget, Enums.Events.WEB_WORKER_PROGRESS, {
    progress,
    type: WorkerTypes.SURFACE_CLIPPING,
    ...(error && { id, error }),
  });
};

/**
 * The clipping planes of each slice of a viewport, by
 * `utilities.getSlicesClippingPlanes` of the core: for a viewport that shows
 * a volume, and for a next viewport that shows a stack, where each image is
 * a slice.
 */
function getSlicesClippingPlanes(viewport: Types.IViewport) {
  return cornerstoneUtilities.getSlicesClippingPlanes(viewport);
}

type Planes = NonNullable<ReturnType<typeof getSlicesClippingPlanes>>;
type TransferredCut = Omit<SurfaceClipResult, 'lines'> & { lines: Uint32Array };
type SliceResults = Map<number, Map<number, TransferredCut>>;
type ClipBatch = {
  surfaces: SurfacesInfo[];
  planesByView: Planes[];
  result: Promise<SliceResults[]>;
};

// Views waiting on the same conversion receive the very same arrays. Join
// only requests from this turn. A later view can have a new plane or mesh.
const pending = new WeakMap<SurfacesInfo['points'], ClipBatch>();

function clipTogether(surfaces: SurfacesInfo[], planes: Planes) {
  const key = surfaces[0].points;
  let batch = pending.get(key);
  if (
    !batch ||
    batch.surfaces.length !== surfaces.length ||
    !batch.surfaces.every(({ points, polys, id, segmentIndex }, index) => {
      const other = surfaces[index];
      return (
        points === other.points &&
        polys === other.polys &&
        id === other.id &&
        segmentIndex === other.segmentIndex
      );
    })
  ) {
    const planesByView: Planes[] = [];
    const result = Promise.resolve().then(() => {
      if (pending.get(key)?.planesByView === planesByView) pending.delete(key);
      return cutSurfaces(surfaces, planesByView);
    });
    batch = { surfaces, planesByView, result };
    pending.set(key, batch);
  }
  const index = batch.planesByView.push(planes) - 1;
  return batch.result.then((cuts) => cuts[index]);
}

async function cutSurfaces(
  surfacesInfo: SurfacesInfo[],
  planesByView: Planes[]
) {
  const surfacesAABB = new Map();
  for (const { points, id } of surfacesInfo) {
    const bounds = surfacesAABBCache.get(points);
    if (bounds) surfacesAABB.set(id, bounds);
  }

  // Compute missing bounds on the mesh already sent for cutting. Receive
  // every slice with the worker result, avoiding a proxy call per slice.
  const result = await runPolySegTask(
    () =>
      workerManager.executeTask<{
        cuts: SliceResults[];
        surfacesAABB: Map<string, unknown>;
      }>(
        'polySeg',
        'cutSurfacesIntoPlanes',
        { surfacesInfo, planesByView, surfacesAABB },
        {
          callbacks: [
            ({ progress, segmentIndex, error }) =>
              triggerWorkerProgress(eventTarget, progress, segmentIndex, error),
          ],
        }
      ),
    true
  );

  for (const { points, id } of surfacesInfo) {
    const bounds = result.surfacesAABB.get(id);
    if (bounds) surfacesAABBCache.set(points, bounds);
  }
  return result.cuts;
}

/**
 * Clips and caches surfaces for a specific viewport. Its tasks go to the
 * polySeg worker before the conversions that wait (`runPolySegTask`).
 *
 * @param surfacesInfo - An array of surfaces information. The id of each
 * surface must name that surface (its geometry id).
 * @param viewport - The volume viewport.
 * @returns The contours of these surfaces on this viewport, by segment index
 * and then by slice. Contours that other viewports or other surfaces got
 * before are not in it. Only the bounding box of a surface is kept between
 * calls, by the array of its points: the module keeps no contour. Undefined
 * for a viewport without slices, as a 3D viewport: there is nothing to cut,
 * and the contour conversion gives no contour, as on the legacy 3D viewport.
 * @throws The promise rejects if the worker fails. An empty cut is a successful
 * result. Requests sharing a failed worker task each receive its error.
 */
export async function clipAndCacheSurfacesForViewport(
  surfacesInfo: SurfacesInfo[],
  viewport: Types.IViewport
) {
  registerPolySegWorker();
  const planesInfo = getSlicesClippingPlanes(viewport);
  if (!planesInfo?.length) {
    return;
  }

  const contoursBySegmentIndex: PolyDataClipCacheType = new Map();
  for (const { segmentIndex } of surfacesInfo) {
    contoursBySegmentIndex.set(Number(segmentIndex), new Map());
  }
  if (!surfacesInfo.length) return contoursBySegmentIndex;

  const { viewPlaneNormal } = viewport.getViewReference();
  const prefix = cachePrefix(viewport, viewPlaneNormal);
  // Preserve the representative normal for almost parallel planes and
  // the original tie order for coincident slices. Never reorder a shared list.
  const current =
    (
      viewport as Types.IViewport & { getSliceIndex?(): number }
    ).getSliceIndex?.() ?? 0;
  const ordered = planesInfo
    .slice()
    .sort(
      (a, b) =>
        Math.abs(a.sliceIndex - current) - Math.abs(b.sliceIndex - current)
    );
  triggerWorkerProgress(eventTarget, 0);
  try {
    const slices = await clipTogether(surfacesInfo, ordered);
    for (const [sliceIndex, results] of slices) {
      const cacheId = prefix + sliceIndex;
      for (const [segmentIndex, result] of results) {
        const cache = contoursBySegmentIndex.get(Number(segmentIndex));
        if (cache)
          updatePolyDataCache(cache, cacheId, { ...result, sliceIndex });
      }
    }
  } finally {
    // Let the caller distinguish a failed worker from an empty cross-section.
    triggerWorkerProgress(eventTarget, 100);
  }
  return contoursBySegmentIndex;
}

function cachePrefix(viewport, viewPlaneNormal) {
  return `${viewport.id}-${pointToString(viewPlaneNormal)}-`;
}

export function generateCacheId(viewport, viewPlaneNormal, sliceIndex) {
  return cachePrefix(viewport, viewPlaneNormal) + sliceIndex;
}

/**
 * Puts the contour of one slice into the cache of one surface on one viewport,
 * with the index of the slice.
 */
export function updatePolyDataCache(
  surfaceCache: Map<string, SurfaceClipResult>,
  cacheId: string,
  polyDataResult: SurfaceClipResult | TransferredCut
) {
  const { points, lines, numberOfCells, sliceIndex } = polyDataResult;
  // Connectivity travels as a transferable buffer. Keep the existing
  // public cache shape for callers that consume or modify a number array.
  const connectivity = Array.isArray(lines)
    ? lines
    : new Array<number>(lines.length);
  if (!Array.isArray(lines)) {
    for (let i = 0; i < lines.length; i++) connectivity[i] = lines[i];
  }
  surfaceCache.set(cacheId, {
    points,
    lines: connectivity,
    numberOfCells,
    sliceIndex,
  });
}
