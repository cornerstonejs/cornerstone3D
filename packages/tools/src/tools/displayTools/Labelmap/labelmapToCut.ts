import { cache, utilities, type Types } from '@cornerstonejs/core';
import {
  getDynamicLabelmapDimensionGroup,
  isDynamicLabelmapVolume,
} from '../../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import { getLabelmapFrames } from '../../../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import { layFrame } from '../../../stateManagement/segmentation/labelmapModel/laidFrame';
import { getShownLabelmap } from '../../../stateManagement/segmentation/labelmapModel/shownLabelmap';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import type { createEmptySliceImageData } from './volumeLabelmapResampledSliceData';
import type { SliceRenderingCamera } from './volumeLabelmapSliceData';

type EmptySlice = Parameters<typeof createEmptySliceImageData>[0];

/** What to cut of a layer for the plane of a view. */
export type LabelmapToCut = {
  /** The time point of the volume, which the volume itself does not tell. */
  dimensionGroupNumber?: number;
} & (
  | { volume: Types.IImageVolume; empty?: undefined }
  // The pane shows no mask image there. The layer stays mounted: one that comes
  // and goes with the slice is mounted a frame after the picture.
  | { volume?: undefined; empty: EmptySlice }
);

/**
 * The mask image that a pane shows of a layer (`getShownLabelmap`), as a volume
 * to cut. Undefined for a layer whose images are not there yet.
 */
export function getLabelmapToCut(
  segmentation: Segmentation,
  layer: LabelmapLayer,
  viewport: Types.IViewport,
  camera: SliceRenderingCamera
): LabelmapToCut | undefined {
  const shown = getShownLabelmap(segmentation, layer, viewport, camera);

  if (shown?.volume) {
    const { volume } = shown;

    if (!isDynamicLabelmapVolume(volume)) return { volume };

    const group = getDynamicLabelmapDimensionGroup(volume, viewport);

    if (group)
      return {
        dimensionGroupNumber: group.dimensionGroupNumber,
        volume: Object.create(volume, {
          isDynamicVolume: { value: () => false },
          voxelManager: { value: group.voxelManager },
        }),
      };
  } else if (shown) {
    const frame = layFrame(shown, camera);

    if (frame) return { volume: frame.volume };
  }

  const empty = getEmptySlice(layer);

  return empty && { empty };
}

/** What an empty slice of a layer has to know: the type of its voxels, and the
 * grid that they come from. */
function getEmptySlice(layer: LabelmapLayer): EmptySlice | undefined {
  const volume = layer.volumeId && cache.getVolume(layer.volumeId);

  if (volume) return volume;

  const image = getLabelmapFrames(layer)
    .imageIds?.map((imageId) => cache.getImage(imageId))
    .find(Boolean);

  if (!image) return;

  const { direction, spacing } = utilities.getImageDataMetadata(image);

  return {
    direction,
    spacing,
    voxelManager: image.voxelManager as Types.IVoxelManager<number>,
  };
}
