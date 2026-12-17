import type { SegmentationModifiedEventType } from '../../types/EventTypes';
import { discardStaleDrafts } from '../../display/draft';
import { triggerSegmentationRenderBySegmentationId } from '../../stateManagement/segmentation/SegmentationRenderingEngine';

const segmentationModifiedListener = function (
  evt: SegmentationModifiedEventType
): void {
  const { segmentationId } = evt.detail;

  discardStaleDrafts(segmentationId);
  triggerSegmentationRenderBySegmentationId(segmentationId);
};

export default segmentationModifiedListener;
