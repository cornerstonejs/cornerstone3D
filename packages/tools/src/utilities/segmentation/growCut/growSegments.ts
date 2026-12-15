import { cache, utilities } from '@cornerstonejs/core';
import type { SegmentTarget } from '../../../display/types';
import { rejectChange } from '../../../stateManagement/records';
import { getReferenceVolumeForSegmentation } from '../getReferenceVolumeForSegmentation';
import { volumeEdit } from '../labelmapWrite';
import { runLabelmapJob } from '../labelmapJob';
import { compute, type GrowCutOptions } from './runGrowCut';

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
      return edit.commit((visit) => {
        for (let i = 0; i < labels.length; i++)
          if (labels[i]) visit(labels[i], i);
      }, true);
    }
  );
}
