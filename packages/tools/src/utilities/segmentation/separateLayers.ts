import type { StorageChange } from '../../stateManagement/editHistory';
import { recordStorage } from '../../stateManagement/editHistory';
import { displayChanged, type Entry } from '../../stateManagement/records';
import {
  addSpareLabelmap,
  bindingForEdit,
  getLabelmap,
  getLabelmaps,
  moveSegmentToPrivateLabelmap,
} from '../../stateManagement/segmentation/labelmapModel';
import { forEachLabelmapImageReference } from '../../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import { GridMismatch } from '../../stateManagement/segmentation/labelmapModel/layerSlices';
import { noFreeLabel } from '../../stateManagement/segmentation/labelmapModel/normalizeLabelmapSegmentationData';
import { hasSeveralImagesPerSource } from '../../stateManagement/segmentation/labelmapModel/mergedLabelmap';
import type { LabelmapRestoreStep } from '../../stateManagement/segmentation/labelmapModel/restoreStep';
import type { Segmentation } from '../../types/SegmentationStateTypes';

/**
 * Give segments a layer of their own before marks are drawn there. A layer
 * shows one label for each voxel, so a proposal that overlaps another segment
 * needs one, and so does a segment that has no image for a slice or several.
 * Nobody sees a difference, so no event tells about new voxels. All segments
 * move or none.
 *
 * @param covers - Source images that each new layer has to have.
 * @returns the change, for the step that needs it
 */
export function separateLayers(
  entries: Iterable<Entry>,
  covers: readonly string[] = []
): StorageChange[] {
  const changes: StorageChange[] = [];
  try {
    for (const entry of entries) {
      const mask = () => entry.parent.data() as Segmentation;
      let step: LabelmapRestoreStep;
      moveSegmentToPrivateLabelmap(mask(), entry.target.segmentIndex, {
        evenAlone: true,
        awaited: true,
        covers,
        moveStepCallback: (made) => (step = made),
      });
      if (!step) throw new Error('Could not give a segment its own layer');
      changes.push({
        entry,
        part: {
          check: (undo) => step.canRestore?.(undo) ?? true,
          replay: (undo) => (undo ? step.undo() : step.redo()),
          announce: () => displayChanged(undefined, entry.target),
        },
      });
    }
  } catch (error) {
    for (const { part } of changes.reverse()) part.replay(true);
    throw error;
  }
  return changes;
}

/** Every source image that some layer of the mask has an image for. */
function sourceImages(mask: Segmentation): string[] {
  const sources = new Set<string>();
  for (const layer of getLabelmaps(mask))
    forEachLabelmapImageReference(layer, (source) => sources.add(source));
  return [...sources];
}

/**
 * A new segment needs a label. When the shared layers have none left, add one
 * that the next segments can share too. This is no edit, as `prepareLayer`.
 *
 * @throws RangeError when there is no way to add a layer, such as for a source
 *   image that is not in the cache
 */
export function makePlace(entry: Entry): void {
  const mask = entry.parent.data() as Segmentation;
  if (
    !mask.representationData.Labelmap ||
    bindingForEdit(mask, entry.target.segmentIndex)
  )
    return;
  let step: LabelmapRestoreStep;
  try {
    step = addSpareLabelmap(mask, sourceImages(mask));
  } catch (error) {
    throw noFreeLabel(error);
  }
  const announce = () => displayChanged(undefined, entry.parent.target);
  recordStorage({
    entry: entry.parent,
    part: {
      check: (undo) => step.canRestore(undo),
      replay: (undo) => (undo ? step.undo() : step.redo()),
      announce,
    },
  });
  announce();
}

/**
 * A stroke draws on one image for each slice of the mask, also where the segment
 * has none yet. Prepare that when the pointer goes down, because the first mark
 * needs it. This is no edit: Undo, Redo and listeners do not notice, also when
 * the stroke is cancelled.
 *
 * @returns false when the segment has no label and cannot get one
 */
export function prepareLayer(entry: Entry): boolean {
  try {
    makePlace(entry);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return false;
  }
  const mask = entry.parent.data() as Segmentation;
  const binding = bindingForEdit(mask, entry.target.segmentIndex);
  const layer = binding && getLabelmap(mask, binding.labelmapId);
  if (!layer?.imageIds?.length) return true;
  const covers = sourceImages(mask);
  const covered = new Set<string>();
  forEachLabelmapImageReference(layer, (reference) => covered.add(reference));
  const lacks = covers.length > covered.size;
  if (!lacks && !hasSeveralImagesPerSource(layer)) return true;
  try {
    for (const change of separateLayers([entry], covers)) recordStorage(change);
  } catch (error) {
    // An image is not in the cache. The tool finds no place and refuses.
    if (!(error instanceof GridMismatch)) throw error;
  }
  displayChanged(undefined, entry.target);
  return true;
}
