import { type Types } from '@cornerstonejs/core';
import type { VolumePreparation } from '../BrushStrategy';
import StrategyCallbacks from '../../../../enums/StrategyCallbacks';
import getOrCreateSegmentationVolume from '../../../../utilities/segmentation/getOrCreateSegmentationVolume';
import {
  getDynamicLabelmapDimensionGroup,
  isDynamicLabelmapImageCovered,
  isDynamicLabelmapVolume,
} from '../../../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';

export default {
  [StrategyCallbacks.EnsureSegmentationVolumeFor3DManipulation]: (
    data: VolumePreparation
  ) => {
    const { operationData, viewport } = data;
    const { segmentationId } = operationData;

    const segVolume = getOrCreateSegmentationVolume(
      segmentationId,
      operationData.segmentIndex
    );

    if (isDynamicLabelmapVolume(segVolume)) {
      // A 4D labelmap: edit the dimension group of the image on display.
      if (viewport) {
        const imageId = viewport.getCurrentImageId();
        if (!isDynamicLabelmapImageCovered(segVolume, imageId)) {
          // No labelmap dimension group for this image: getStrategyData stops the edit.
          operationData.segmentationVoxelManager = undefined;
          return;
        }
      }
      operationData.segmentationVoxelManager = getDynamicLabelmapDimensionGroup(
        segVolume,
        viewport
      )?.voxelManager;
      operationData.segmentationImageData = segVolume.imageData;
      return;
    }

    if (!segVolume) {
      return;
    }

    operationData.segmentationVoxelManager =
      segVolume.voxelManager as Types.IVoxelManager<number>;
    operationData.segmentationImageData = segVolume.imageData;
    return;
  },
};
