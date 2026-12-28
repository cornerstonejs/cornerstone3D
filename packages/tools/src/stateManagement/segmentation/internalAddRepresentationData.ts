import type { LabelmapSegmentationData } from '../../types/LabelmapTypes';
import type { ContourSegmentationData } from '../../types/ContourTypes';
import type { SurfaceSegmentationData } from '../../types/SurfaceTypes';
import { getSegmentation } from './getSegmentation';
import SegmentationRepresentations from '../../enums/SegmentationRepresentations';
import { updateSegmentations } from './updateSegmentations';
type SegmentationData =
  | LabelmapSegmentationData
  | ContourSegmentationData
  | SurfaceSegmentationData;

type AddRepresentationData = {
  segmentationId: string;
  type: SegmentationRepresentations;
  data: SegmentationData;
};

/**
 * This will add representation data to the segmentation, for rendering.
 * Each segmentation can have multiple representation data, for example
 * labelmap, contour and surface representation data. For each representation
 * the relevant data should be provided, for instance for the labelmap
 * representation the volumeId should be provided, for contour the contour data
 * which includes geometryIds of the contour sets, and for surface the surface
 * data which includes geometryId of the points and cells.
 *
 * Note: if the representation data already exists for the segmentation, it will
 * be overwritten.
 *
 * @param segmentationId - id of the segmentation
 * @param representationData - representation data to add, it can be either
 * labelmap, contour or surface representation data.
 */
function internalAddRepresentationData({
  segmentationId,
  type,
  data,
}: AddRepresentationData) {
  const segmentation = getSegmentation(segmentationId);

  if (!segmentation) {
    throw new Error(`Segmentation ${segmentationId} not found`);
  }

  if (!Object.values(SegmentationRepresentations).includes(type))
    throw new Error('Invalid representation type ' + type);
  if (data) Object.assign(segmentation.representationData, { [type]: data });
}

/** A caller replacing data performs an edit. The internal cache fill above
 * is separate so a viewer can also render a derived surface on read-only data. */
export function addRepresentationData({
  segmentationId,
  type,
  data,
}: AddRepresentationData): boolean {
  if (!Object.values(SegmentationRepresentations).includes(type))
    throw new Error('Invalid representation type ' + type);
  const mask = getSegmentation(segmentationId);
  if (!mask || !data) return false;
  return updateSegmentations([
    {
      segmentationId,
      payload: {
        representationData: { ...mask.representationData, [type]: data },
      },
    },
  ]);
}

export default internalAddRepresentationData;
