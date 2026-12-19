import { internalConvertStackToVolumeLabelmap } from '../SegmentationStateManager';
import { triggerSegmentationModified } from '../triggerSegmentationEvents';

/**
 * Changes the state of a segmentation: its primary labelmap, given as
 * images, also gets a volume over the same images, and
 * `SEGMENTATION_MODIFIED` fires. The layer keeps its images, takes the id of
 * the volume and is stored as a volume from then on; no voxel is copied. A
 * 4D labelmap gets the volume of its dimension groups, and its images stay
 * the stored data. No viewport is required.
 *
 * An application does not need it when a viewport changes plane or render
 * backend: a viewport draws and edits a labelmap given as images or as a
 * volume, on any plane and backend.
 *
 * @param args.segmentationId - The segmentation.
 * @param args.options.volumeId - The id of the volume; a new id when it is
 *   not given.
 * @returns Whether it changed the segmentation. False, with the
 *   segmentation unchanged, when it does not exist or refuses the change,
 *   when its labelmap has no images or more than one image for an image of
 *   its source, or when the labelmap changed while the volume was made.
 */
export async function convertStackToVolumeLabelmap(args: {
  segmentationId: string;
  options?: { volumeId?: string };
}): Promise<boolean> {
  const converted = await internalConvertStackToVolumeLabelmap(args);
  if (converted) triggerSegmentationModified(args.segmentationId);
  return converted;
}
