import { utilities } from '@cornerstonejs/core';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import {
  createPatch,
  planClear,
} from '../../../utilities/segmentation/labelmapPatch';
import { performEdit } from '../../editHistory';
import { getEntry, guard, rejectChange } from '../../records';

/**
 * Erases all voxels of a segment, in every phase, as one step in history. The
 * segment keeps its label, color and place. An empty segment gives false.
 */
export function clearSegmentValue(
  segmentationId: string,
  segmentIndex: number
): boolean {
  const target = { segmentationId, segmentIndex };
  const entry = getEntry(target);
  if (!guard(entry, true)) return false;
  const { sourceRepresentation } = entry.parent.data() as Segmentation;
  if (sourceRepresentation && sourceRepresentation !== 'Labelmap')
    return rejectChange('representation', target);
  const plan = planClear(entry);
  if (!plan) return rejectChange('noTarget', target);
  if (plan.empty) return false;
  performEdit({
    id: utilities.uuidv4(),
    operationType: 'labelmap',
    affected: [entry],
    parts: [createPatch(entry.parent, plan, [entry])],
  });
  return true;
}
