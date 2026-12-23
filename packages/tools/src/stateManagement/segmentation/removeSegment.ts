import { outsideBatch } from '../batchScope';
import type { ReplayStatus } from '@cornerstonejs/core/utilities/historyMemo/bridge';
import { finishInterpolation } from '../../utilities/contours/interpolation/interpolationQueue';
import { finishWaitingInput } from '../../eventListeners/pointerState';
import {
  createPatch,
  planClear,
} from '../../utilities/segmentation/labelmapPatch';
import { performEdit, replayAll, type Presence } from '../editHistory';
import { cancelSegmentDrawing } from '../../display/drawing';
import { captureSegmentPixels } from './labelmapModel/segmentPixels';
import { cache, utilities } from '@cornerstonejs/core';
import {
  attach,
  detach,
  getEntry,
  guard,
  isCurrent,
  rejectChange,
} from '../records';
import type { Annotation } from '../../types/AnnotationTypes';
import { presencePart } from '../annotation/annotationPresence';
import { getSegmentation } from './getSegmentation';
import {
  getSegmentBinding,
  getLabelmapForSegment,
  registerLabelmap,
  removeSegmentBinding,
  setSegmentBinding,
  syncLegacyLabelmapData,
} from './labelmapModel';
import {
  triggerSegmentationDataModified,
  triggerSegmentationModified,
} from './triggerSegmentationEvents';

/** Another member of a group replays first, so only the storage can be checked. */
const LATER: Presence = new Map();

/** Delete one segment as one step in history. Pixels, contour families,
 * metadata, ordering, active selection and label mapping belong to it. */
export function removeSegment(
  segmentationId: string,
  segmentIndex: number,
  options: { setNextSegmentAsActive?: boolean } = {}
): boolean {
  outsideBatch();
  finishWaitingInput();
  finishInterpolation();
  const target = { segmentationId, segmentIndex };
  const entry = getEntry(target);
  if (!guard(entry, true)) return false;
  const mask = getSegmentation(segmentationId);
  let segment = mask.segments[segmentIndex];
  const { Labelmap, Surface } = mask.representationData;
  const geometry = Surface?.geometryIds?.get(segmentIndex);
  const derived = mask.sourceRepresentation !== 'Surface';
  const position = mask.segmentOrder?.indexOf(segmentIndex) ?? -1;
  const binding = Labelmap && getSegmentBinding(mask, segmentIndex);
  const layer = binding && getLabelmapForSegment(mask, segmentIndex);
  const plan = binding && planClear(entry);
  if (binding && !plan) return rejectChange('noTarget', target);
  const pixels = plan && createPatch(entry.parent, plan, [entry]);
  cancelSegmentDrawing(entry);
  if (!isCurrent(entry) || !guard(entry, true)) return false;
  const contours = [...entry.children]
    .filter((child) => child.target.annotationUID)
    .map((child) => child.data() as Annotation);
  const annotations = contours.length
    ? presencePart(contours, false, entry)
    : undefined;

  let restored: ReturnType<typeof captureSegmentPixels>;
  let active = false;
  /** The segment itself, with its place in the list, its label and surface. */
  const row = {
    replay(undo: boolean) {
      const data = getSegmentation(segmentationId);
      const { segments, representationData } = data;
      const map = representationData.Labelmap;
      const surfaces = representationData.Surface?.geometryIds;
      const order = (data.segmentOrder ??= Object.keys(segments).map(Number));
      if (undo) {
        // A row without a place would get a label of the shared layer.
        if (binding) {
          if (!map.labelmaps[binding.labelmapId]) registerLabelmap(data, layer);
          setSegmentBinding(data, segmentIndex, { ...binding });
        }
        if (active) data.activeSegmentIndex = segmentIndex;
        segments[segmentIndex] = segment;
        order.splice(position < 0 ? order.length : position, 0, segmentIndex);
        // Only source geometry survives deletion. A derived surface is
        // regenerated from the restored pixels or contours.
        if (geometry && !derived) surfaces?.set(segmentIndex, geometry);
        attach(entry);
        return;
      }
      detach(entry, true);
      active = data.activeSegmentIndex === segmentIndex;
      if (active) data.activeSegmentIndex = undefined;
      // An application can have renamed it since the last Undo.
      segment = segments[segmentIndex];
      delete segments[segmentIndex];
      data.segmentOrder = order.filter((i) => i !== segmentIndex);
      if (binding) removeSegmentBinding(data, segmentIndex);
      const removedGeometry = surfaces?.get(segmentIndex);
      surfaces?.delete(segmentIndex);
      if (derived && removedGeometry && cache.getGeometry(removedGeometry)) {
        cache.removeGeometryLoadObject(removedGeometry);
      }
      if (active && options.setNextSegmentAsActive !== false) {
        const remaining = data.segmentOrder.filter((i) => i && segments[i]);
        const next = remaining[position] ?? remaining.at(-1);
        data.activeSegmentIndex = next;
      }
    },
  };
  const voxels = {
    replay(undo: boolean, first?: boolean) {
      pixels?.replay(undo, first);
      if (undo && binding)
        restored = captureSegmentPixels(
          getSegmentation(segmentationId),
          segmentIndex
        );
    },
  };
  const remove = {
    check(undo: boolean, presence?: Presence): ReplayStatus {
      // The label comes back with the row, before the pixels.
      if (pixels?.check(undo, LATER) === 'retired') return 'retired';
      if (
        !undo &&
        [...entry.children].some(
          (item) =>
            presence?.get(item) !== false &&
            !contours.includes(item.data() as Annotation)
        )
      )
        return 'retired';
      // The other members of a group can still free the label or erase voxels.
      if (!presence) {
        const data = getSegmentation(segmentationId);
        if (!undo && restored && !restored(data)) return 'retired';
        if (undo && binding) {
          const map = data.representationData.Labelmap;
          const occupant =
            map?.labelmaps?.[binding.labelmapId]?.labelToSegmentIndex?.[
              binding.labelValue
            ];
          if (!map || (occupant && occupant !== segmentIndex)) return 'retired';
        }
      }
      return annotations?.check(undo, presence) ?? true;
    },
    replay(undo: boolean, first?: boolean) {
      // Undo goes backwards. The voxels and the contours need the row.
      const parts = [...(annotations ? [annotations] : []), voxels, row];
      replayAll(parts, undo, first);
      const data = getSegmentation(segmentationId);
      if (data.representationData.Labelmap) syncLegacyLabelmapData(data);
    },
    announce(undo: boolean, first?: boolean) {
      annotations?.announce(undo);
      if (plan && !plan.empty) pixels.announce(undo, first);
      else
        triggerSegmentationDataModified(
          segmentationId,
          undefined,
          segmentIndex
        );
      triggerSegmentationModified(segmentationId);
    },
  };
  performEdit({
    id: segment.segmentUID ?? utilities.uuidv4(),
    operationType: 'segmentation',
    items: [{ entry, added: false }],
    affected: [],
    owned: () => annotations?.entries ?? [],
    parts: [remove],
  });
  return true;
}
