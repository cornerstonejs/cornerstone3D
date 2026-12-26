import { utilities } from '@cornerstonejs/core';
import type { SegmentLabelmapBindingState } from '../../types/LabelmapTypes';
import type { Segment, Segmentation } from '../../types/SegmentationStateTypes';
import type { EditItem } from '../editHistory';
import { attach, isAwaited, keepPlace, withdraw, type Entry } from '../records';
import {
  bindingForEdit,
  ensureLabelmapState,
  getLabelmap,
  getSegmentBinding,
  removeSegmentBinding,
  setSegmentBinding,
} from './labelmapModel';
import { noFreeLabel } from './labelmapModel/normalizeLabelmapSegmentationData';
import { holdsVoxels } from './labelmapModel/segmentPixels';

export function insertSegment(mask: Segmentation, record: Segment) {
  const { segmentIndex } = record;
  const map = ensureLabelmapState(mask);
  if (map) {
    const binding = bindingForEdit(mask, segmentIndex);
    if (!binding) throw noFreeLabel();
    map.segmentBindings[segmentIndex] = binding;
  }
  mask.segments[segmentIndex] = record;
  mask.segmentOrder ??= Object.keys(mask.segments).map(Number);
  if (!mask.segmentOrder.includes(segmentIndex))
    mask.segmentOrder.push(segmentIndex);
  ensureLabelmapState(mask);
}

export function takeSegment(mask: Segmentation, index: number) {
  delete mask.segments[index];
  mask.segmentOrder = mask.segmentOrder?.filter((value) => value !== index);
  if (mask.representationData.Labelmap) removeSegmentBinding(mask, index);
}

/** The number of a new segment. A stroke that waits for a decision at the next
 * number keeps it. */
export function nextSegmentIndex(parent: Entry): number {
  const { segmentationId } = parent.target;
  const { segments } = parent.data() as Segmentation;
  let segmentIndex = Math.max(0, ...Object.keys(segments).map(Number)) + 1;
  while (isAwaited({ segmentationId, segmentIndex })) segmentIndex++;
  return segmentIndex;
}

export type SegmentRow = {
  readonly item: EditItem;
  /** There is no row at the moment: before the edit and after its Undo. */
  readonly absent: boolean;
  /** Redo needs the label that the voxels were stored with. */
  readonly free: boolean;
  /** The segment has voxels or contours now. */
  readonly inUse: boolean;
  insert(): void;
  remove(): void;
};

/**
 * The row of a segment that an edit creates: an added segment, a copy, or the
 * first stroke on a number without a segment. Undo takes the row back with its
 * contents. It stays while something without a step uses it, such as voxels
 * that an application wrote there. Redo brings the same segment back.
 */
export function segmentRow(
  entry: Entry,
  fields: Partial<Segment> = {}
): SegmentRow {
  const { parent } = entry;
  const { segmentIndex } = entry.target;
  const mask = () => parent.data() as Segmentation;
  let record: Segment = {
    segmentUID: utilities.uuidv4(),
    label: 'Segment ' + segmentIndex,
    locked: false,
    cachedStats: {},
    ...fields,
    segmentIndex,
  };
  entry.locked = record.locked;
  let home: SegmentLabelmapBindingState | undefined;
  let present = false;
  let stays = false;

  function inUse() {
    const data = mask();
    const { sourceRepresentation = 'Labelmap' } = data;
    return (
      entry.children.size > 0 ||
      (sourceRepresentation === 'Labelmap' &&
        !!getSegmentBinding(data, segmentIndex) &&
        holdsVoxels(data, segmentIndex))
    );
  }

  return {
    item: { entry, added: true, stays: () => stays },
    get absent() {
      return !present;
    },
    get free() {
      if (!home) return true;
      const layer = getLabelmap(mask(), home.labelmapId);
      const occupant = layer?.labelToSegmentIndex?.[home.labelValue];
      return !!layer && (occupant ?? segmentIndex) === segmentIndex;
    },
    get inUse() {
      return inUse();
    },
    insert() {
      if (!stays) {
        const data = mask();
        if (home) setSegmentBinding(data, segmentIndex, { ...home });
        insertSegment(data, record);
        const binding = getSegmentBinding(data, segmentIndex);
        home ??= binding && { ...binding };
        attach(entry, true);
        keepPlace(entry);
        parent.revision++;
      }
      present = true;
      stays = false;
    },
    remove() {
      const data = mask();
      stays = inUse();
      present = stays;
      // Keep the changes that an application made to the row.
      record = data.segments[segmentIndex];
      if (stays) return;
      takeSegment(data, segmentIndex);
      withdraw(entry);
      parent.revision++;
    },
  };
}
