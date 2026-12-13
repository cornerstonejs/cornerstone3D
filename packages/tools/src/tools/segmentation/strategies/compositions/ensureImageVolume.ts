import { utilities } from '@cornerstonejs/core';
import type { VolumePreparation } from '../BrushStrategy';
import StrategyCallbacks from '../../../../enums/StrategyCallbacks';
import { getReferenceVolumeForSegmentation } from '../../../../utilities/segmentation/getReferenceVolumeForSegmentation';
import getOrCreateImageVolume from '../../../../utilities/segmentation/getOrCreateImageVolume';

export default {
  [StrategyCallbacks.EnsureImageVolumeFor3DManipulation]: ({
    operationData,
    viewport,
  }: VolumePreparation) => {
    const { segmentationId, segmentIndex } = operationData;
    const reference =
      getReferenceVolumeForSegmentation(segmentationId, {
        viewport,
        segmentIndex,
      }) ?? getOrCreateImageVolume(viewport?.getImageIds?.());

    if (!reference)
      throw new Error('Volume is not reconstructable for sphere manipulation');
    const image = utilities.getViewportVolume(viewport, reference);
    operationData.imageVoxelManager = image.voxelManager;
    operationData.imageData = image.imageData;
  },
};
