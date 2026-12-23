import { outsideBatch } from '../batchScope';
import { finishWaitingInput } from '../../eventListeners/pointerState';
import { getToolGroupForViewport } from '../../store/ToolGroupManager';
import { invalidateBrushCursor } from '../../utilities/segmentation/invalidateBrushCursor';
import { getSegmentation } from './getSegmentation';
import { getViewportsWithSegmentation } from './getViewportIdsWithSegmentation';
import { triggerSegmentationModified } from './triggerSegmentationEvents';
import { getActiveSegmentIndex } from './getActiveSegmentIndex';
/**
 * Set the active segment index for a segmentation Id. It fires a global state
 * modified event. Also it invalidates the brush cursor for all toolGroups that
 * has the segmentationId as active segment (since the brush cursor color
 * should change as well)
 *
 * @triggers SEGMENTATION_MODIFIED
 * @param segmentationId - The id of the segmentation that the segment belongs to.
 * @param segmentIndex - The index of the segment to be activated.
 */
function setActiveSegmentIndex(
  segmentationId: string,
  segmentIndex: number
): void {
  outsideBatch();
  const segmentation = getSegmentation(segmentationId);

  if (!segmentation) throw new Error('Unknown segmentation ' + segmentationId);
  if (!Number.isSafeInteger(segmentIndex) || segmentIndex < 1)
    throw new Error('Invalid segment index');
  if (segmentation.activeSegmentIndex === segmentIndex) return;
  finishWaitingInput();

  // Selection is presentation state, including on read-only imports. Strokes
  // that wait for a decision stay with the segment they were drawn for.
  segmentation.activeSegmentIndex = segmentIndex;
  triggerSegmentationModified(segmentationId);
  const viewports = getViewportsWithSegmentation(segmentationId);
  viewports.forEach((viewport) => {
    const toolGroup = getToolGroupForViewport(
      viewport.id,
      viewport.renderingEngineId
    );
    if (!toolGroup) {
      return;
    }
    invalidateBrushCursor(toolGroup.id);
  });
}

export { setActiveSegmentIndex, getActiveSegmentIndex };
