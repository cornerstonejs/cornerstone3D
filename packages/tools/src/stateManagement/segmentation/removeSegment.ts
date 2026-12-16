import { outsideBatch } from '../batchScope';
import { dependOn, retireActions } from '../records';
import { cancelSegmentDrawing } from '../../display/drawing';
import { captureSegmentPixels } from './labelmapModel/segmentPixels';
import { cache, utilities, type Types } from '@cornerstonejs/core';
import {
  attach,
  canReattach,
  detach,
  getEntry,
  guard,
  isCurrent,
  protectedBy,
  rejectChange,
} from '../records';
import type { Annotation } from '../../types/AnnotationTypes';
import { annotationPresence } from '../annotation/annotationPresence';
import { getSegmentation } from './getSegmentation';
import { planClear } from './helpers/clearSegmentValue';
import {
  getSegmentBinding,
  getLabelmapForSegment,
  setSegmentBinding,
  syncLegacyLabelmapData,
} from './helpers/labelmapSegmentationState';
import {
  triggerSegmentationDataModified,
  triggerSegmentationModified,
} from './triggerSegmentationEvents';

/** Delete one segment. With recordHistory, pixels, contour families, metadata,
 * ordering, active selection and label mapping belong to the same step. */
export function removeSegment(
  segmentationId: string,
  segmentIndex: number,
  options: { setNextSegmentAsActive?: boolean; recordHistory?: boolean } = {}
): boolean {
  outsideBatch();
  const target = { segmentationId, segmentIndex };
  const entry = getEntry(target);
  if (!guard(entry, true)) return false;
  const mask = getSegmentation(segmentationId);
  const segment = mask.segments[segmentIndex];
  const { Labelmap, Surface } = mask.representationData;
  const geometry = Surface?.geometryIds?.get(segmentIndex);
  const derived = mask.sourceRepresentation !== 'Surface';
  const position = mask.segmentOrder?.indexOf(segmentIndex) ?? -1;
  const binding = Labelmap && getSegmentBinding(mask, segmentIndex);
  const layer = binding && getLabelmapForSegment(mask, segmentIndex);
  const pixels = binding && planClear(mask, segmentIndex);
  if (binding && !pixels) return rejectChange('noTarget', target);
  cancelSegmentDrawing(entry);
  if (!isCurrent(entry) || !guard(entry, true)) return false;
  const contours = [...entry.children]
    .filter((child) => child.target.annotationUID)
    .map((child) => child.data() as Annotation);
  const annotations = contours.length
    ? annotationPresence(contours, false, entry)
    : undefined;
  const remember = !!options.recordHistory;

  let restored: ReturnType<typeof captureSegmentPixels>;
  let active = false;
  const memo: Types.Memo = {
    id: segment.segmentUID ?? utilities.uuidv4(),
    operationType: 'segmentation',
    canRestore(undo, presence) {
      if (undo ? !canReattach(entry) : !isCurrent(entry)) return 'retired';
      if (pixels && !pixels.current()) return 'retired';
      if (!undo && restored && !restored(getSegmentation(segmentationId)))
        return 'retired';
      if (
        !undo &&
        [...entry.children].some(
          (item) =>
            presence?.get(item) !== false &&
            !contours.includes(item.data() as Annotation)
        )
      )
        return 'retired';
      if (undo && binding) {
        const map = getSegmentation(segmentationId).representationData.Labelmap;
        const occupant =
          map?.labelmaps?.[binding.labelmapId]?.labelToSegmentIndex?.[
            binding.labelValue
          ];
        if (!map || (occupant && occupant !== segmentIndex)) return 'retired';
      }
      presence?.set(entry, undo);
      const status = annotations?.canRestore(undo, presence) ?? true;
      return status === true ? !protectedBy(entry, 'readOnly') : status;
    },
    onBlocked: () => rejectChange('readOnly', target),
    restoreMemo(undo = true) {
      const data = getSegmentation(segmentationId);
      const { segments, representationData } = data;
      const map = representationData.Labelmap;
      const surfaces = representationData.Surface?.geometryIds;
      const order = (data.segmentOrder ??= Object.keys(segments).map(Number));
      if (undo) {
        if (active) data.activeSegmentIndex = segmentIndex;
        segments[segmentIndex] = segment;
        order.splice(position < 0 ? order.length : position, 0, segmentIndex);
        if (binding) {
          map.labelmaps[binding.labelmapId] ??= layer;
          setSegmentBinding(data, segmentIndex, binding);
        }
        // Only source geometry survives deletion. A derived surface is
        // regenerated from the restored pixels or contours.
        if (geometry && !derived) surfaces?.set(segmentIndex, geometry);
        attach(entry);
        pixels?.apply(true);
        if (binding) restored = captureSegmentPixels(data, segmentIndex);
        annotations?.restoreMemo(true);
      } else {
        annotations?.restoreMemo(false);
        pixels?.apply(false);
        detach(entry, remember);
        active = data.activeSegmentIndex === segmentIndex;
        if (active) data.activeSegmentIndex = undefined;
        delete segments[segmentIndex];
        data.segmentOrder = order.filter((i) => i !== segmentIndex);
        if (binding) {
          delete map.segmentBindings[segmentIndex];
          const storage = map.labelmaps[binding.labelmapId];
          delete storage.labelToSegmentIndex[binding.labelValue];
          if (
            storage.labelmapId !== map.primaryLabelmapId &&
            !Object.keys(storage.labelToSegmentIndex).length
          ) {
            delete map.labelmaps[storage.labelmapId];
          }
        }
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
      }
      if (map) syncLegacyLabelmapData(data);
      if (pixels?.changed) pixels.notify();
      else
        triggerSegmentationDataModified(
          segmentationId,
          undefined,
          segmentIndex
        );
      triggerSegmentationModified(segmentationId);
    },
  };
  memo.restoreMemo(false);
  if (remember)
    utilities.HistoryMemo.DefaultHistoryMemo.push(dependOn(memo, [entry]));
  else retireActions([entry]);
  return true;
}
