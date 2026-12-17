import { outsideBatch } from '../../stateManagement/batchScope';
import { cache, utilities, type Types } from '@cornerstonejs/core';
import { capturePreviewSession, LabelmapDraft } from '../../display/draft';
import { check } from '../../display/evaluation';
import type { SegmentTarget } from '../../display/types';
import {
  editEntry,
  guardMemo,
  checkWrite,
  rejectChange,
} from '../../stateManagement/records';
import {
  getLabelValueForSegment,
  bindingForEdit,
  resolveLabelmapForSegment,
} from '../../stateManagement/segmentation/labelmapModel';
import {
  getDynamicLabelmapDimensionGroup,
  isDynamicLabelmapVolume,
} from '../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import { triggerSegmentationDataModified } from '../../stateManagement/segmentation/events/triggerSegmentationDataModified';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import { captureRevision } from '../captureRevision';
import getOrCreateSegmentationVolume from './getOrCreateSegmentationVolume';
import { planLabelmapWrite, type Scan } from './planLabelmapWrite';

import type { MaskDelta } from './maskDelta';

type Options = {
  viewport?: Types.IViewport;
  recordHistory?: boolean;
  overwrite?: boolean;
  preview?: boolean;
  singleImage?: { id: string; volume: Types.IImageVolume };
};

/** Resolve the actual layer and phase once. A worker can keep the return
 * value across an await. It must publish through commit, which checks again. */
export function volumeEdit(target: SegmentTarget, options: Options = {}) {
  outsideBatch();
  const { segmentationId, segmentIndex } = target;
  const {
    viewport,
    overwrite = false,
    recordHistory = false,
    preview = false,
  } = options;
  if (preview && !viewport)
    throw new Error('A mask preview requires a viewport');
  const entry = editEntry(target);
  function allowed() {
    const result = viewport
      ? check(viewport, 'paint', target)
      : checkWrite(entry);
    if ('reason' in result)
      return rejectChange(result.reason, target, viewport);
    if (overwrite) {
      const all = checkWrite(entry.parent, true);
      if ('reason' in all) return rejectChange(all.reason, target, viewport);
    }
    return true;
  }
  if (!allowed()) return;
  const mask = entry.parent.data() as Segmentation;
  if (mask.sourceRepresentation && mask.sourceRepresentation !== 'Labelmap') {
    rejectChange('representation', target, viewport);
    return;
  }
  const imageId = options.singleImage?.id;
  const image = imageId ? cache.getImage(imageId) : undefined;
  const volume =
    options.singleImage?.volume ??
    getOrCreateSegmentationVolume(segmentationId, segmentIndex);
  if (
    !volume ||
    (imageId &&
      (!image ||
        !resolveLabelmapForSegment(mask, segmentIndex)?.imageIds?.includes(
          imageId
        )))
  ) {
    rejectChange('noTarget', target, viewport);
    return;
  }
  const phase = getDynamicLabelmapDimensionGroup(volume, viewport);
  if (!phase && isDynamicLabelmapVolume(volume)) {
    rejectChange('scope', target, viewport);
    return;
  }
  const dimensionGroupNumber = phase?.dimensionGroupNumber;
  const pixels = (image?.voxelManager ??
    phase?.voxelManager ??
    volume.voxelManager) as Types.IVoxelManager<number>;
  const label = getLabelValueForSegment(mask, segmentIndex);
  const layerId = bindingForEdit(mask, segmentIndex)?.labelmapId;
  const current = captureRevision(target, viewport);
  const samePreview =
    preview && capturePreviewSession(entry.parent, dimensionGroupNumber);
  const mounted = () =>
    cache.getVolume(volume.volumeId) === volume &&
    (!imageId || cache.getImage(imageId) === image);
  const matches = () => {
    const latest = entry.parent.data() as Segmentation;
    return (
      mounted() &&
      getLabelValueForSegment(latest, segmentIndex) === label &&
      bindingForEdit(latest, segmentIndex)?.labelmapId === layerId
    );
  };
  function writable() {
    if (
      !current() ||
      (samePreview && !samePreview()) ||
      !matches() ||
      getDynamicLabelmapDimensionGroup(volume, viewport)
        ?.dimensionGroupNumber !== dimensionGroupNumber
    ) {
      return rejectChange('changedWhileRunning', target, viewport);
    }
    return allowed();
  }

  function show(changes: MaskDelta) {
    if (!preview || !writable()) return false;
    planLabelmapWrite({
      entry,
      source: pixels,
      scan: (visit) => changes.forEach((value, index) => visit(value, index)),
      omitted: (index) => changes.delete(index),
      viewport,
      imageId,
      dimensionGroupNumber,
      previewOnly: true,
    });
    return LabelmapDraft.show(
      {
        target,
        pixels,
        viewport,
        volumeId: image ? undefined : volume.volumeId,
        imageId,
      },
      changes,
      changes.slices
    );
  }

  function commit(scan: Scan, growSeeds = false) {
    if (preview || !writable()) return false;
    const patch = planLabelmapWrite({
      entry,
      source: pixels,
      scan,
      viewport,
      imageId,
      dimensionGroupNumber,
      overwrite,
      growSeeds,
    });
    if (!patch) return false;
    const notify = () =>
      triggerSegmentationDataModified(
        segmentationId,
        patch.slices,
        patch.affected.length > 1 ? undefined : segmentIndex,
        { dimensionGroupNumber }
      );
    if (!patch.apply(false, true)) return false;
    if (recordHistory) {
      utilities.HistoryMemo.DefaultHistoryMemo.push(
        guardMemo(
          {
            id: utilities.uuidv4(),
            operationType: 'labelmap',
            canRestore: (undo) =>
              (undo && patch.moved ? mounted() : matches())
                ? patch.canRestore(undo)
                : 'retired',
            restoreMemo(undo = true) {
              if (patch.apply(undo)) notify();
            },
          },
          patch.affected
        )
      );
    }
    notify();
    return true;
  }
  return {
    volume,
    pixels,
    label,
    entry,
    viewport,
    current,
    show,
    commit,
    dimensionGroupNumber,
  };
}
