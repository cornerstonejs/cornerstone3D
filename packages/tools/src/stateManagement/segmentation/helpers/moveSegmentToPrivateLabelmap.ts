import { getEntry, guard, guardMemo } from '../../../display/targets';
import { utilities } from '@cornerstonejs/core';
import { getSegmentation } from '../getSegmentation';
import { triggerSegmentationDataModified } from '../triggerSegmentationEvents';
import { moveSegmentToPrivateLabelmap as moveSegmentToPrivateLayer } from '../labelmapModel/privateLabelmap';

const { DefaultHistoryMemo } = utilities.HistoryMemo;

/**
 * Moves a segment to a new labelmap layer that holds only that segment. After
 * the move, the segment can overlap the other segments of the segmentation.
 * An app can request this before painting. Brushes also separate layers
 * when the overwrite policy would otherwise discard existing pixels.
 *
 * @param segmentationId - The unique identifier of the segmentation.
 * @param segmentIndex - The index of the segment to move.
 * @param options - Optional. recordHistory: when true, record the move in
 * history, so that undo puts the segment back on its previous layer.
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
      if (!options?.recordHistory) {
        return;
      }

      DefaultHistoryMemo.push(
        guardMemo(
          {
            id: segmentationId,
            operationType: 'labelmap',
            canRestore: step.canRestore,
            restoreMemo: (undo) => {
              if (undo) {
                step.undo();
              } else {
                step.redo();
              }
              triggerSegmentationDataModified(segmentationId);
            },
          },
          entry ? [entry] : []
        )
      );
    },
  });

  triggerSegmentationDataModified(segmentationId);

  return layer?.labelmapId;
}
