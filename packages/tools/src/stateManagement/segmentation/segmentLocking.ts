import { getSegmentation } from '../../stateManagement/segmentation/getSegmentation';
import { getEntry, protectedBy } from '../../display/targets';

/**
 * Get the locked status for a segment index in a segmentation
 * @param segmentationId - The id of the segmentation that the segment
 * belongs to.
 * @param segmentIndex - The index of the segment
 * @returns A boolean value indicating whether the segment is locked or not.
 * An undeclared segment index is not locked.
 */
function isSegmentIndexLocked(
  segmentationId: string,
  segmentIndex: number
): boolean {
  const segmentation = getSegmentation(segmentationId);

  if (!segmentation) {
    throw new Error(`No segmentation state found for ${segmentationId}`);
  }

  const { segments } = segmentation;
  const entry = segmentIndex > 0 && getEntry({ segmentationId, segmentIndex });
  return entry
    ? protectedBy(entry, 'locked') || protectedBy(entry, 'readOnly')
    : segments?.[segmentIndex]?.locked === true;
}

/**
 * Get the locked segments for a segmentation
 * @param segmentationId - The id of the segmentation to get locked
 * segments for.
 * @returns An array of locked segment indices.
 */
function getLockedSegmentIndices(segmentationId: string): number[] | [] {
  const segmentation = getSegmentation(segmentationId);

  if (!segmentation) {
    throw new Error(`No segmentation state found for ${segmentationId}`);
  }

  const { segments } = segmentation;
  const lockedSegmentIndices = Object.keys(segments).filter((segmentIndex) =>
    isSegmentIndexLocked(segmentationId, Number(segmentIndex))
  );
  return lockedSegmentIndices.map((segmentIndex) => parseInt(segmentIndex));
}

export { isSegmentIndexLocked, getLockedSegmentIndices };
