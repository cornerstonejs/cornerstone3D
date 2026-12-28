import { getWebWorkerManager, type Types } from '@cornerstonejs/core';
import { WorkerTypes } from '../../enums';
import { registerComputeWorker } from '../registerComputeWorker';
import {
  triggerWorkerProgress,
  getSegmentationDataForWorker,
  prepareVolumeStrategyDataForWorker,
  prepareStackDataForWorker,
} from './utilsForWorker';

export type SegmentBidirectional = {
  segmentIndex: number;
  majorAxis: [Types.Point3, Types.Point3];
  minorAxis: [Types.Point3, Types.Point3];
  maxMajor: number;
  maxMinor: number;
};

/**
 * Largest pair of perpendicular axes for each segment in the displayed
 * group. With collective mode, measure the union once, using the first
 * segment's index. Empty segments have no result.
 */
export async function getSegmentLargestBidirectional({
  segmentationId,
  segmentIndices,
  viewport,
  mode = 'individual',
}: {
  segmentationId: string;
  segmentIndices: number | number[];
  viewport?: Types.IViewport;
  mode?: 'individual' | 'collective';
}): Promise<SegmentBidirectional[]> {
  registerComputeWorker();
  const tasks = getSegmentationDataForWorker(
    segmentationId,
    segmentIndices,
    viewport,
    mode
  );
  if (!tasks?.length) return [];
  triggerWorkerProgress(WorkerTypes.COMPUTE_LARGEST_BIDIRECTIONAL, 0);
  try {
    const results = await Promise.all(
      tasks.map((task) =>
        task.reconstructableVolume
          ? calculateVolumeBidirectional(task)
          : calculateStackBidirectional(task)
      )
    );
    return results.flat();
  } finally {
    triggerWorkerProgress(WorkerTypes.COMPUTE_LARGEST_BIDIRECTIONAL, 100);
  }
}

/**
 * Calculate bidirectional measurements for a volume
 * @param operationData - The operation data
 * @param indices - The segment indices
 * @returns Bidirectional measurement data
 */
async function calculateVolumeBidirectional({ operationData, indices }) {
  // Get the strategy data
  const strategyData = prepareVolumeStrategyDataForWorker(operationData);

  if (!strategyData) return [];
  const { segmentationVoxelManager, segmentationImageData } = strategyData;

  const slices = operationData.selection.maskedSlices(
    segmentationVoxelManager,
    segmentationImageData
  );
  if (!slices)
    throw new Error(
      'Incomplete labelmap data for ' + operationData.segmentationId
    );

  const segmentationInfo = {
    slices,
    dimensions: segmentationImageData.getDimensions(),
    spacing: segmentationImageData.getSpacing(),
    origin: segmentationImageData.getOrigin(),
    direction: segmentationImageData.getDirection(),
  };

  const bidirectionalData = await getWebWorkerManager().executeTask(
    'compute',
    'getSegmentLargestBidirectionalInternal',
    {
      segmentationInfo,
      indices,
    }
  );

  return bidirectionalData;
}

/**
 * Calculate bidirectional measurements for a stack
 * @param segImageIds - The segmentation image IDs
 * @param indices - The segment indices
 * @returns Bidirectional measurement data
 */
async function calculateStackBidirectional({
  segImageIds,
  indices,
  operationData,
}) {
  // Get segmentation and image info for each image in the stack
  const { segmentationInfo } = prepareStackDataForWorker(segImageIds);
  segmentationInfo.forEach((frame, i) => {
    frame.scalarData = operationData.selection.slice(
      frame.scalarData,
      segImageIds[i]
    );
  });

  const bidirectionalData = await getWebWorkerManager().executeTask(
    'compute',
    'getSegmentLargestBidirectionalInternal',
    {
      segmentationInfo,
      indices,
      isStack: true,
    }
  );

  return bidirectionalData;
}
