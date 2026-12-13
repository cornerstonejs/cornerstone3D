import {
  utilities,
  getWebWorkerManager,
  type Types,
} from '@cornerstonejs/core';
import {
  getSegmentationDataForWorker,
  prepareVolumeStrategyDataForWorker,
  triggerWorkerProgress,
} from './utilsForWorker';
import { WorkerTypes } from '../../enums';
import { registerComputeWorker } from '../registerComputeWorker';

type Grid = Pick<
  Types.IImageVolume,
  'dimensions' | 'origin' | 'spacing' | 'direction'
>;

function geometry(imageData: Types.IImageVolume['imageData']): Grid {
  return {
    dimensions: imageData.getDimensions(),
    spacing: imageData.getSpacing(),
    origin: imageData.getOrigin(),
    direction: imageData.getDirection(),
  };
}

function sameGrid(a: Grid, b: Grid) {
  return (
    utilities.isEqual(a.dimensions, b.dimensions) &&
    utilities.isEqual(a.direction, b.direction) &&
    utilities.isEqual(a.spacing, b.spacing) &&
    utilities.isEqual(a.origin, b.origin)
  );
}

/**
 * Calculate total metabolic tumor volume (mL) and total lesion glycolysis.
 * Select the label on its own layer in each mask. Count overlaps once.
 * The optional viewport selects the dimension group for both masks and PET.
 */
export async function computeMetabolicStats({
  segmentationIds,
  segmentIndex,
  viewport,
}: {
  segmentationIds: readonly string[];
  segmentIndex: number;
  viewport?: Types.IViewport;
}): Promise<{ tmtv: number; tlg: number }> {
  if (
    !segmentationIds.length ||
    !Number.isSafeInteger(segmentIndex) ||
    segmentIndex < 1
  )
    throw new Error('Expected a segmentation and a positive segment index');

  let union: Uint8Array;
  let intensities: Types.IImageVolume['voxelManager'];
  let imageInfo: Grid & { scalarData: ArrayLike<number> };
  for (const id of new Set(segmentationIds)) {
    const [task] =
      getSegmentationDataForWorker(id, segmentIndex, viewport, 'individual') ??
      [];
    const data =
      task?.reconstructableVolume &&
      prepareVolumeStrategyDataForWorker(task.operationData);
    if (
      !data?.segmentationVoxelManager ||
      !data.imageVoxelManager ||
      !data.imageData
    )
      throw new Error('Missing labelmap or source volume for ' + id);
    const grid = geometry(data.segmentationImageData);
    const reference = geometry(data.imageData);
    if (
      !sameGrid(grid, reference) ||
      (imageInfo && !sameGrid(imageInfo, reference))
    ) {
      throw new Error(
        'Metabolic statistics require masks and source images on the same grid'
      );
    }
    if (intensities && intensities !== data.imageVoxelManager) {
      throw new Error(
        'Metabolic statistics require the same source for every mask'
      );
    }
    if (!imageInfo) {
      intensities = data.imageVoxelManager;
      const values = data.imageVoxelManager.getCompleteScalarDataArray();
      imageInfo = { ...reference, scalarData: values };
      union = new Uint8Array(values.length);
    }
    const selected = task.operationData.selection.volume(
      data.segmentationVoxelManager.getCompleteScalarDataArray(),
      data.segmentationImageData
    );
    if (!selected?.length || selected.length !== union.length)
      throw new Error('Incomplete data for ' + id);
    for (let i = 0; i < union.length; i++)
      if (selected[i] === segmentIndex) union[i] = 1;
  }
  // This is worker input, never a registered volume. Concurrent requests can
  // use different dimensions or phases without replacing another job's data.
  registerComputeWorker();
  triggerWorkerProgress(WorkerTypes.COMPUTE_STATISTICS, 0);
  try {
    return await getWebWorkerManager().executeTask(
      'compute',
      'computeMetabolicStats',
      {
        segmentationInfo: { ...imageInfo, scalarData: union },
        imageInfo,
      }
    );
  } finally {
    triggerWorkerProgress(WorkerTypes.COMPUTE_STATISTICS, 100);
  }
}
