import { recordStorage } from '../../editHistory';
import { getEntry, guard } from '../../records';
import { getSegmentation } from '../getSegmentation';
import { triggerSegmentationDataModified } from '../triggerSegmentationEvents';
import { moveSegmentToPrivateLabelmap as moveSegmentToPrivateLayer } from '../labelmapModel/privateLabelmap';

/**
 * Moves a segment to a new labelmap layer that holds only that segment. After
 * the move, the segment can overlap the other segments of the segmentation.
 * An app can request this before painting. An edit also separates layers when
 * the overwrite policy would otherwise discard existing pixels.
 *
 * Nothing on screen changes, so the move takes no press of Undo, and Redo keeps
 * its steps. The move belongs to the latest step in history: Undo of that step
 * also takes the move back, and so does Redo of a later one. Every step then
 * finds the voxels where it left them.
 *
 * @param segmentationId - The unique identifier of the segmentation.
 * @param segmentIndex - The index of the segment to move.
 * @returns The id of the layer that holds the segment, or undefined when the
 * segment has no layer. A segment that is already alone on its layer stays
 * there, unless the layer has several mask images for one source image. The
 * new layer has one image for each.
 */
export function moveSegmentToPrivateLabelmap(
  segmentationId: string,
  segmentIndex: number
): string | undefined {
  const entry = getEntry({ segmentationId, segmentIndex });
  if (entry && !guard(entry)) return;
  const segmentation = getSegmentation(segmentationId);
  if (!segmentation?.representationData.Labelmap) {
    return;
  }

  let moved = false;
  const layer = moveSegmentToPrivateLayer(segmentation, segmentIndex, {
    moveStepCallback: (step) => {
      moved = true;
      recordStorage({
        entry,
        part: {
          check: (undo) => step.canRestore?.(undo) ?? true,
          replay: (undo) => (undo ? step.undo() : step.redo()),
          announce: () => triggerSegmentationDataModified(segmentationId),
        },
      });
    },
  });
  if (moved) triggerSegmentationDataModified(segmentationId);

  return layer?.labelmapId;
}
