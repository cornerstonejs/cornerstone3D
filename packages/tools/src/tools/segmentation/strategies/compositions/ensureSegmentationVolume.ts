import { utilities, cache } from '@cornerstonejs/core';
import StrategyCallbacks from '../../../../enums/StrategyCallbacks';
import getOrCreateSegmentationVolume from '../../../../utilities/segmentation/getOrCreateSegmentationVolume';
import {
  getDynamicLabelmapDimensionGroup,
  isDynamicLabelmapImageCovered,
  isDynamicLabelmapVolume,
  syncDynamicLabelmapVolumeToImageId,
} from '../../../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';

export default {
  [StrategyCallbacks.EnsureSegmentationVolumeFor3DManipulation]: (data) => {
    const { operationData, viewport } = data;
    const { segmentationId, imageIds: segImageIds } = operationData;

    const segVolume = getOrCreateSegmentationVolume(segmentationId);

    if (isDynamicLabelmapVolume(segVolume)) {
      // A 4D labelmap: edit the dimension group of the image on display.
      if (viewport) {
        const imageId = viewport.getCurrentImageId();
        if (!isDynamicLabelmapImageCovered(segVolume, imageId)) {
          // No labelmap dimension group for this image: getStrategyData stops the edit.
          operationData.segmentationVoxelManager = undefined;
          return;
        }
        syncDynamicLabelmapVolumeToImageId(segVolume, imageId);
      }
      operationData.segmentationVoxelManager =
        getDynamicLabelmapDimensionGroup(segVolume).voxelManager;
      operationData.segmentationImageData = segVolume.imageData;
      return;
    }

    // Get referenced image IDs from viewport or from segmentation image IDs
    const referencedImageIds = viewport
      ? viewport.getImageIds()
      : segImageIds.map((imageId) => cache.getImage(imageId).referencedImageId);

    const isValidVolumeForSphere = utilities.isValidVolume(referencedImageIds);
    if (!isValidVolumeForSphere) {
      throw new Error('Volume is not reconstructable for sphere manipulation');
    }

    if (!segVolume) {
      return;
    }

    operationData.segmentationVoxelManager = segVolume.voxelManager;
    operationData.segmentationImageData = segVolume.imageData;
    return;
  },
};
