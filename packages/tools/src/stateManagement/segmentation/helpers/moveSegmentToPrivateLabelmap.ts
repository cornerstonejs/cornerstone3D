import { recordEdit, recordStorage, type EditPart } from '../../editHistory';
import { getEntry, guard } from '../../records';
import { getSegmentation } from '../getSegmentation';
import { triggerSegmentationDataModified } from '../triggerSegmentationEvents';
import { moveSegmentToPrivateLabelmap as moveSegmentToPrivateLayer } from '../labelmapModel/privateLabelmap';

/**
 * Moves a segment to a new labelmap layer that holds only that segment. After
 * the move, the segment can overlap the other segments of the segmentation.
 * An app can request this before painting. Brushes also separate layers
 * when the overwrite policy would otherwise discard existing pixels.
 *
 * @param segmentationId - The unique identifier of the segmentation.
 * @param segmentIndex - The index of the segment to move.
 * @param options - Optional. recordHistory: when true, the move is a step of
 * its own, so that undo puts the segment back on its previous layer. Otherwise
 * it belongs to the latest step, because nothing on screen changes. Older
 * steps then still find the voxels where they left them.
 * @returns The id of the layer that holds the segment, or undefined when the
 * segment has no layer. When the segment is already alone on its layer, the
 * segment stays on that layer.
 */
export function moveSegmentToPrivateLabelmap(
  segmentationId: string,
  segmentIndex: number,
  options?: { recordHistory?: boolean }
): string | undefined {
  const entry = getEntry({ segmentationId, segmentIndex });
  if (entry && !guard(entry)) return;
  const segmentation = getSegmentation(segmentationId);
  if (!segmentation?.representationData.Labelmap) {
    return;
  }

  const layer = moveSegmentToPrivateLayer(segmentation, segmentIndex, {
    moveStepCallback: (step) => {
      const move: EditPart = {
        // Other members of a group can still change the voxels.
        check: (undo, presence) =>
          !!presence || (step.canRestore?.(undo) ?? true),
        replay: (undo) => (undo ? step.undo() : step.redo()),
        announce: () => triggerSegmentationDataModified(segmentationId),
      };
      if (!options?.recordHistory) return recordStorage(entry, move);
      recordEdit({
        id: segmentationId,
        operationType: 'labelmap',
        affected: entry ? [entry] : [],
        parts: [move],
      });
    },
  });

  triggerSegmentationDataModified(segmentationId);

  return layer?.labelmapId;
}
