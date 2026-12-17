import { utilities } from '@cornerstonejs/core';
import type { VolumePreparation } from '../BrushStrategy';
import StrategyCallbacks from '../../../../enums/StrategyCallbacks';
import { getReferenceVolumeForSegmentation } from '../../../../utilities/segmentation/getReferenceVolumeForSegmentation';
import { getOrCreateRegularImageVolume } from '../../../../internal/imageVolume';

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
      }) ?? getOrCreateRegularImageVolume(viewport?.getImageIds?.());

    if (!reference) return;
    const image = utilities.getViewportVolume(viewport, reference);
    operationData.imageVoxelManager = image.voxelManager;
    operationData.imageData = image.imageData;
  },
};
