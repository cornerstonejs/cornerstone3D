import type { Types } from '@cornerstonejs/core';
import { transfer } from 'comlink';
import {
  cache,
  eventTarget,
  getWebWorkerManager,
  triggerEvent,
  Enums,
  utilities,
} from '@cornerstonejs/core';

import * as cornerstoneTools from '@cornerstonejs/tools';
import type { Types as ToolsTypes } from '@cornerstonejs/tools';

import {
  cropLabelmapToBlock,
  findSegmentBounds,
  getSegmentBlock,
} from './cropLabelmapToSegment';
import type { LabelmapFrame } from './cropLabelmapToSegment';

// The worker returns coordinates and topology. IDs and frame metadata
// are assigned when the caller adds the surface to the geometry cache.
export type RawSurface = Pick<Types.SurfaceData, 'points' | 'polys'>;

const { WorkerTypes } = cornerstoneTools.Enums;
const { computeVolumeLabelmapFromStack } =
  cornerstoneTools.utilities.segmentation;

const cs3dLogger = utilities.logger.polySegLog.getLogger(
  'Surface.convertLabelmapToSurface'
);

const workerManager = getWebWorkerManager();

const MIB = 1024 * 1024;
/** Conservatively budget the widest native input type, including the Int32 fallback. */
const WORKER_BYTES_PER_VOXEL = 4;
const MAX_BATCH_MIB = 0.5;
const MAX_BATCH_BLOCKS = 16;
/**
 * The largest block, in MiB at four bytes per voxel, that goes to the
 * worker. It starts at the 2 GiB heap of the worker, and it drops to the size
 * of each block of at least `MIN_LIMIT_MIB` that fails, so a block of that size
 * or more is not tried again.
 */
let maxBlockMiB = 2048;
/** A smaller block cannot fill the 2 GiB heap, so its failure is not about size. */
const MIN_LIMIT_MIB = 256;

const triggerWorkerProgress = (
  progress: number,
  id: number,
  error?: string
) => {
  triggerEvent(eventTarget, Enums.Events.WEB_WORKER_PROGRESS, {
    progress,
    type: WorkerTypes.POLYSEG_LABELMAP_TO_SURFACE,
    id,
    error,
  });
};

/**
 * Reports a segment that has no surface. The event has progress 100, so a
 * viewer closes its progress notification, and `error` gives the reason.
 */
const reportFailure = (segmentIndex: number, error: string) => {
  cs3dLogger.warn(error);
  triggerWorkerProgress(100, segmentIndex, error);
};

async function getLabelmapVolume(
  labelmapRepresentationData: ToolsTypes.LabelmapSegmentationData
): Promise<Types.IImageVolume> {
  let { volumeId } =
    labelmapRepresentationData as ToolsTypes.LabelmapSegmentationDataVolume;

  if (!volumeId) {
    const { imageIds } =
      labelmapRepresentationData as ToolsTypes.LabelmapSegmentationDataStack;
    ({ volumeId } = await computeVolumeLabelmapFromStack({ imageIds }));
  }

  return cache.getVolume(volumeId);
}

/**
 * Gives the frames of a labelmap volume: the runs of an RLE image, the array of
 * a volume that holds one, or `getSliceData` otherwise.
 */
function getLabelmapFrames(
  volume: Types.IImageVolume
): (k: number) => LabelmapFrame {
  const { dimensions, imageIds, voxelManager } = volume;
  const [width, height, depth] = dimensions;
  const frameSize = width * height;
  // A volume that holds its own array gives frames without a copy.
  const scalarData = voxelManager.getWritableScalarData?.();
  // A dynamic volume lists the images of every group, so frame k is not imageIds[k].
  const frameImageIds = imageIds?.length === depth ? imageIds : undefined;

  return (k: number): LabelmapFrame => {
    if (scalarData) {
      return { data: scalarData.subarray(k * frameSize, (k + 1) * frameSize) };
    }
    const image = frameImageIds && cache.getImage(frameImageIds[k]);
    const map = image?.voxelManager?.map;
    if (
      map instanceof utilities.RLEVoxelMap &&
      map.width === width &&
      map.height === height &&
      !map.defaultValue
    ) {
      return { map: map as utilities.RLEVoxelMap<number> };
    }
    // Borrow a dense image only when its grid already matches this slice.
    // The worker receives a private crop. Always let the volume handle
    // scaling, missing frames, and multi-group or multi-component data.
    if (
      image?.columns === width &&
      image.rows === height &&
      voxelManager.numberOfComponents === 1
    ) {
      const data = image.voxelManager?.getWritableScalarData?.();
      if (data?.length === frameSize) {
        return { data };
      }
    }
    return {
      data: voxelManager.getSliceData({ sliceIndex: k, slicePlane: 2 }),
    };
  };
}

type BlockRequest = {
  scalarData: Types.PixelDataTypedArray;
  dimensions: Types.Point3;
  spacing: Types.Point3;
  origin: Types.Point3 | Float32Array;
  direction: Types.Mat3;
  segmentIndex: number;
};

type Job = { index: number; blockMiB: number; request: BlockRequest };
type Reply = { surface?: RawSurface; progress?: number[]; error?: string };

// Transfer only private, cropped arrays. A single large request streams
// progress as it runs. Small crops can share a message and its return trip.
async function dispatch(jobs: Job[]): Promise<Reply[]> {
  const blocks = jobs.map((job) => job.request);
  const buffers = blocks
    .map(({ scalarData }) => scalarData.buffer)
    .filter((buffer): buffer is ArrayBuffer => buffer instanceof ArrayBuffer);
  if (jobs.length === 1) {
    const block = blocks[0];
    const surface = await workerManager.executeTask<RawSurface>(
      'polySeg',
      'convertLabelmapToSurface',
      transfer(block, buffers),
      {
        callbacks: [
          (progress) => triggerWorkerProgress(progress, block.segmentIndex),
        ],
      }
    );
    return [{ surface }];
  }
  return workerManager.executeTask<Reply[]>(
    'polySeg',
    'convertLabelmapBlocks',
    transfer({ blocks }, buffers)
  );
}

async function sendJobs(jobs: Job[], results: (RawSurface | undefined)[]) {
  for (const { request } of jobs) {
    triggerWorkerProgress(0, request.segmentIndex);
  }
  let replies: Reply[];
  try {
    replies = await dispatch(jobs);
  } catch (error) {
    // A worker-level failure affects the message. A conversion failure
    // inside a live worker is reported separately for that segment.
    replies = jobs.map(() => ({ error: String(error) }));
  }
  for (const [i, { index, blockMiB, request }] of jobs.entries()) {
    const { segmentIndex } = request;
    const { surface, progress, error } = replies[i];
    progress?.forEach((value) => triggerWorkerProgress(value, segmentIndex));
    if (!error) {
      results[index] = surface;
      triggerWorkerProgress(100, segmentIndex);
      continue;
    }
    cs3dLogger.warn(error);
    let message = `The 3D surface of segment ${segmentIndex} failed (${Math.ceil(blockMiB)} MiB).`;
    if (blockMiB >= MIN_LIMIT_MIB) {
      maxBlockMiB = Math.min(maxBlockMiB, blockMiB);
      message += ' Segments of this size or more are not converted now.';
    }
    reportFailure(segmentIndex, message);
  }
}

/**
 * Converts segments of a labelmap to surfaces.
 *
 * A single scan finds the bounds of every requested segment. Each worker
 * request carries only its cropped block. Small crops can overlap in flight.
 *
 * A segment with no voxels gets an empty surface, and the worker is not started
 * for it. A segment gets no surface (`undefined`), so the caller keeps its last
 * surface, when:
 * - its block is at least the block limit (`maxBlockMiB`),
 * - the worker fails for it (a block of `MIN_LIMIT_MIB` or more then lowers the
 *   limit to its size), or
 * - the volume is destroyed during the conversion.
 *
 * For the first two, a WEB_WORKER_PROGRESS event with progress 100 and an
 * `error` message reports the failure.
 *
 * @param labelmapRepresentationData - The labelmap segmentation data.
 * @param segmentIndices - The indices of the segments to convert.
 * @returns The surface of each segment, in the order of `segmentIndices`.
 */
export async function convertLabelmapToSurfaces(
  labelmapRepresentationData: ToolsTypes.LabelmapSegmentationData,
  segmentIndices: number[]
): Promise<(RawSurface | undefined)[]> {
  const volume = await getLabelmapVolume(labelmapRepresentationData);
  const { dimensions, spacing, direction, voxelManager } = volume;
  const getFrame = getLabelmapFrames(volume);
  const boundsBySegment = await findSegmentBounds(
    dimensions,
    getFrame,
    segmentIndices
  );

  const surfaces = new Array<RawSurface | undefined>(
    segmentIndices.length
  ).fill(undefined);
  // While one small batch runs, crop and dispatch the next. Keep at most
  // two batches in flight. Large allocations run alone so a failure can
  // lower the limit before we try the next one.
  let previous: Promise<void> | undefined;
  let pending: Job[] = [];
  let pendingMiB = 0;

  try {
    for (const [index, segmentIndex] of segmentIndices.entries()) {
      // The scans yield, so the volume can be destroyed (imageData null) meanwhile.
      if (!volume.imageData) {
        continue;
      }
      const bounds = boundsBySegment.get(segmentIndex);
      if (!bounds) {
        surfaces[index] = { points: [], polys: [] };
        continue;
      }

      const block = getSegmentBlock(bounds, dimensions);
      const [blockWidth, blockHeight, blockDepth] = block.dimensions;
      const blockMiB =
        (blockWidth * blockHeight * blockDepth * WORKER_BYTES_PER_VOXEL) / MIB;
      if (
        pending.length &&
        (pending.length === MAX_BATCH_BLOCKS ||
          pendingMiB + blockMiB > MAX_BATCH_MIB)
      ) {
        const first = previous;
        previous = sendJobs(pending, surfaces);
        await first;
        pending = [];
        pendingMiB = 0;
        if (!volume.imageData) continue;
      }
      if (blockMiB > MAX_BATCH_MIB && previous) {
        await previous;
        previous = undefined;
        if (!volume.imageData) continue;
      }
      if (blockMiB >= maxBlockMiB) {
        reportFailure(
          segmentIndex,
          `Segment ${segmentIndex} is too large for a 3D surface (${Math.ceil(blockMiB)} MiB, limit ${Math.ceil(maxBlockMiB)} MiB).`
        );
        continue;
      }

      const scalarData = await cropLabelmapToBlock(
        dimensions,
        getFrame,
        voxelManager.getConstructor(),
        block
      );
      if (!volume.imageData) {
        continue;
      }

      const job: Job = {
        index,
        blockMiB,
        request: {
          scalarData,
          dimensions: block.dimensions,
          spacing,
          origin: volume.imageData.indexToWorld(block.start),
          direction,
          segmentIndex,
        },
      };
      if (blockMiB <= MAX_BATCH_MIB) {
        pending.push(job);
        pendingMiB += blockMiB;
      } else {
        await sendJobs([job], surfaces);
      }
    }
    if (volume.imageData && pending.length) await sendJobs(pending, surfaces);
  } finally {
    await previous;
  }
  return surfaces;
}
