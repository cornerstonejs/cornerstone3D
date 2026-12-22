import { VoxelReplay } from '../../../utilities/segmentation/voxelReplay';
import { utilities } from '@cornerstonejs/core';
import type { ReplayStatus } from '@cornerstonejs/core/utilities/historyMemo/bridge';
import { performEdit, type EditPart } from '../../editHistory';
import { getEntry, guard, rejectChange } from '../../records';
import { getSegmentation } from '../getSegmentation';
import { triggerSegmentationDataModified } from '../triggerSegmentationEvents';
import {
  getSegmentBinding,
  getLabelmapForSegment,
} from './labelmapSegmentationState';
import {
  pixelSources,
  labelRuns,
  forEachIndex,
} from '../labelmapModel/segmentPixels';
import type { Segmentation } from '../../../types/SegmentationStateTypes';

/** Scan once before writing. A segment may use a non-identity label value and
 * may span several dimension groups. Store just runs of its committed pixels. */
export function planClear(mask: Segmentation, segmentIndex: number) {
  const binding = getSegmentBinding(mask, segmentIndex);
  const layer = getLabelmapForSegment(mask, segmentIndex);
  if (!binding || !layer) return;
  const replay = new VoxelReplay();
  const sources = pixelSources(layer);
  if (!sources) return;
  const { labelValue } = binding;
  const changes = sources
    .map(({ pixels, group }) => ({
      pixels,
      group,
      runs: labelRuns(pixels, labelValue),
    }))
    .filter((item) => item.runs.length);
  const modified = new Set(changes.map((item) => item.group));
  function restorable(undo: boolean) {
    const left = undo ? 0 : labelValue;
    return changes.some(({ pixels, runs }) => {
      for (let n = 0; n < runs.length; n += 2)
        for (let index = runs[n]; index < runs[n + 1]; index++)
          if (replay.owns(pixels, index, left)) return true;
      return false;
    });
  }
  return {
    changed: !!changes.length,
    check(undo: boolean): ReplayStatus {
      if (!sources.every((item) => item.current())) return 'retired';
      return restorable(undo) || 'superseded';
    },
    replay(undo: boolean) {
      for (const { pixels, runs } of changes) {
        forEachIndex(runs, (index) =>
          replay.write(pixels, index, labelValue, 0, undo)
        );
      }
    },
    announce() {
      for (const dimensionGroupNumber of modified) {
        triggerSegmentationDataModified(
          mask.segmentationId,
          undefined,
          segmentIndex,
          { dimensionGroupNumber }
        );
      }
    },
  } satisfies EditPart & { changed: boolean };
}

/** Clear all phases without changing the segment's label, color or binding. */
export function clearSegmentValue(
  segmentationId: string,
  segmentIndex: number,
  options?: { recordHistory?: boolean }
): boolean {
  const target = { segmentationId, segmentIndex };
  const entry = getEntry(target);
  if (!guard(entry, true)) return false;
  const mask = getSegmentation(segmentationId);
  if (mask.sourceRepresentation && mask.sourceRepresentation !== 'Labelmap')
    return rejectChange('representation', target);
  const plan = planClear(mask, segmentIndex);
  if (!plan) return rejectChange('noTarget', target);
  if (!plan.changed) return false;
  performEdit(
    {
      id: utilities.uuidv4(),
      operationType: 'labelmap',
      affected: [entry],
      parts: [plan],
    },
    !!options?.recordHistory
  );
  return true;
}
