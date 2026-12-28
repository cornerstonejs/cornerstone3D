import type { SegmentationModifiedEventType } from '../../types/EventTypes';
import { refreshDrafts } from '../../display/draft';
import { triggerSegmentationRenderBySegmentationId } from '../../stateManagement/segmentation/SegmentationRenderingEngine';

const segmentationModifiedListener = function (
  evt: SegmentationModifiedEventType
): void {
  const { segmentationId } = evt.detail;

  refreshDrafts(segmentationId);
  triggerSegmentationRenderBySegmentationId(segmentationId);
};

export default segmentationModifiedListener;
