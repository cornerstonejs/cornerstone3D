import type { SegmentationDataModifiedEventType } from '../../types/EventTypes';
import { discardStaleDrafts } from '../../display/draft';
import {
  triggerSegmentationRenderBySegmentationId,
  triggerSegmentationRenderForModified,
} from '../../stateManagement/segmentation/SegmentationRenderingEngine';
import { isPhaseChange } from '../../stateManagement/segmentation/events/triggerSegmentationDataModified';
import onLabelmapSegmentationDataModified from './labelmap/onLabelmapSegmentationDataModified';
import { getSegmentation } from '../../stateManagement/segmentation/getSegmentation';
import { updateContourCutsOfModifiedSegmentation } from '../../tools/displayTools/Contour/contourCuts';

/** A callback function that is called when the segmentation data is modified which
 *  often is as a result of tool interactions e.g., scissors, eraser, etc.
 */
const onSegmentationDataModified = function (
  evt: SegmentationDataModifiedEventType
): void {
  const { segmentationId } = evt.detail;
  const mask = getSegmentation(segmentationId);
  if (!mask) return;
  if (!isPhaseChange(evt.detail)) discardStaleDrafts(segmentationId);
  const { representationData } = mask;

  if (representationData.Labelmap) {
    onLabelmapSegmentationDataModified(evt);
  }

  if (!evt.detail.voxelsUnchanged)
    updateContourCutsOfModifiedSegmentation(segmentationId);

  // A whole phase switch must repaint on the next frame. Waiting for
  // playback to go quiet would freeze the overlay for the entire cine.
  if (isPhaseChange(evt.detail)) {
    triggerSegmentationRenderBySegmentationId(segmentationId);
    return;
  }
  // Data modifications stream in at brush-stroke frequency; this trigger
  // renders cheap viewports live and defers projection-heavy ones (labelmap
  // over MIP) until the stream goes quiet.
  triggerSegmentationRenderForModified(segmentationId);
};

export default onSegmentationDataModified;
