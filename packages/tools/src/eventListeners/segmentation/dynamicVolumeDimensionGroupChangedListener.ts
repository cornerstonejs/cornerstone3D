import { cache, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { getSegmentations } from '../../stateManagement/segmentation/getSegmentations';
import { getLabelmaps } from '../../stateManagement/segmentation/labelmapModel/labelmapLayerStore';
import {
  isDynamicLabelmapVolume,
  syncDynamicLabelmapVolume,
} from '../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import { notifyDimensionGroupChanged } from '../../stateManagement/segmentation/events/triggerSegmentationDataModified';

/**
 * Listens to the core DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED event.
 *
 * A 4D labelmap moves to the dimension group that the image volume now shows. A 3D
 * labelmap over the images of the dynamic volume keeps its voxels, but its
 * statistics now use the new dimension group. Both get SEGMENTATION_DATA_MODIFIED
 * with the new `dimensionGroupNumber`; the 3D labelmap also gets
 * `voxelsUnchanged`. A 4D labelmap that was made from contours moves too, but
 * the contours are the data, and nothing happened to them.
 */
const dynamicVolumeDimensionGroupChangedListener = function (
  evt: CustomEvent
): void {
  const imageVolume = cache.getVolume(evt.detail?.volumeId);

  if (!imageVolume) {
    return;
  }

  const { dimensionGroupNumber } = imageVolume as Types.IDynamicImageVolume;

  getSegmentations().forEach((segmentation) => {
    let changed = false;
    let followsImageVolume = false;

    getLabelmaps(segmentation).forEach((layer) => {
      const labelmapVolumeId = layer.volumeId ?? layer.geometryVolumeId;
      const labelmapVolume =
        labelmapVolumeId && cache.getVolume(labelmapVolumeId);

      if (isDynamicLabelmapVolume(labelmapVolume)) {
        const moved = syncDynamicLabelmapVolume(labelmapVolume, imageVolume);
        changed ||= moved && segmentation.sourceRepresentation !== 'Contour';
        return;
      }

      // A layer registered with a volume has no imageIds; use its volume.
      const firstImageId = layer.imageIds?.[0];
      const referencedImageId =
        (firstImageId && cache.getImage(firstImageId)?.referencedImageId) ??
        labelmapVolume?.referencedImageIds?.[0];
      followsImageVolume ||=
        !!referencedImageId &&
        imageVolume.getImageURIIndex(
          utilities.imageIdToURI(referencedImageId)
        ) > -1;
    });

    if (changed || followsImageVolume) {
      notifyDimensionGroupChanged({
        segmentationId: segmentation.segmentationId,
        dimensionGroupNumber,
        ...(changed ? {} : { voxelsUnchanged: true }),
      });
    }
  });
};

export default dynamicVolumeDimensionGroupChangedListener;
