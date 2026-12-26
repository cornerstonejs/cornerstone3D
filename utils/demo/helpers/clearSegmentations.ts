import { utilities } from '@cornerstonejs/core';
import { segmentation } from '@cornerstonejs/tools';

/**
 * Empty all segments, for a button of the user. The group is one step of Undo.
 * It respects locks, and reaches segments that the library keeps on a layer of
 * their own. Writing to the mask images does none of this.
 */
export default function clearSegmentations(segmentationIds: string[]) {
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  history.startGroupRecording();
  try {
    for (const segmentationId of segmentationIds) {
      const mask = segmentation.state.getSegmentation(segmentationId);
      for (const segmentIndex of Object.keys(mask?.segments ?? {}))
        segmentation.helpers.clearSegmentValue(
          segmentationId,
          Number(segmentIndex)
        );
    }
  } finally {
    // While the group is open, Undo is off.
    history.endGroupRecording();
  }
}
