import { cache, utilities } from '@cornerstonejs/core';
import type { SegmentTarget } from '../../../display/types';
import {
  checkWrite,
  rejectChange,
  type Entry,
} from '../../../stateManagement/records';
import { check } from '../../../display/evaluation';
import { getSegmentBinding } from '../../../stateManagement/segmentation/labelmapModel';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import type { Marks } from '../editRegions';
import { getReferenceVolumeForSegmentation } from '../getReferenceVolumeForSegmentation';
import { volumeEdit, type OpenLabelmapEdit } from '../labelmapWrite';
import { runLabelmapJob } from '../labelmapJob';
import { compute, type GrowCutOptions } from './runGrowCut';

// Growth fills empty space, so it never takes a voxel from a segment.
const NOTHING: ReadonlySet<Entry> = new Set();

/** The editable segments on the layer of the target, with their labels. */
function growingSegments({ entry, viewport, bindings }: OpenLabelmapEdit) {
  const [{ labelmapId }] = bindings;
  const mask = entry.parent.data() as Segmentation;
  return [...entry.parent.children].flatMap((segment) => {
    const { segmentIndex } = segment.target;
    const stored = segmentIndex && getSegmentBinding(mask, segmentIndex);
    if (stored?.labelmapId !== labelmapId) return [];
    const { allowed } = viewport
      ? check(viewport, 'paint', segment.target)
      : checkWrite(segment);
    return allowed ? [{ segment, label: stored.labelValue }] : [];
  });
}

function labelMarks(
  labels: ArrayLike<number>,
  size: number,
  label: number
): Marks {
  return {
    visit(slice, { paint }) {
      const base = slice * size;
      for (let i = 0; i < size; i++) if (labels[base + i] === label) paint(i);
    },
  };
}

/** Propagate the seeds on the target segment's layer. A seed keeps its
 * original label. Protected segments participate as boundaries only. */
export async function run(
  target: SegmentTarget,
  options: GrowCutOptions & { recordHistory?: boolean } = {}
) {
  const { viewport } = options;
  const edit = volumeEdit(target, options);
  if (!edit) return false;
  const reference = getReferenceVolumeForSegmentation(target.segmentationId, {
    viewport,
    segmentIndex: target.segmentIndex,
  });
  if (
    !reference ||
    !utilities.isEqual(reference.dimensions, edit.volume.dimensions)
  ) {
    return rejectChange('noTarget', target, viewport);
  }
  return runLabelmapJob(
    edit,
    () => compute(reference, edit.pixels.getCompleteScalarDataArray(), options),
    ({ labels }) => {
      if (cache.getVolume(reference.volumeId) !== reference)
        return rejectChange('changedWhileRunning', target, viewport);
      const seeds = growingSegments(edit);
      return (
        seeds.length > 0 &&
        edit.commit(
          seeds.map(({ segment, label }) => ({
            target: segment,
            policy: NOTHING,
            scope: 'background',
            marks: labelMarks(labels, edit.frame.size, label),
          }))
        )
      );
    }
  );
}
