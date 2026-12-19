import { utilities, type Types } from '@cornerstonejs/core';
import type { Annotation } from '../../types/AnnotationTypes';
import { outsideBatch } from '../batchScope';
import { check } from '../../display/evaluation';
import { annotationEntry, checkWrite, rejectChange } from '../records';
import { pendingAnnotationEdit } from './annotationEdit';
import { invalidateAnnotation } from './annotationState';
import { triggerAnnotationModified } from './helpers/state';
import {
  isThresholdRange,
  placeRangeHandles,
  sliceCoordinate,
  updateThresholdProjections,
  type Boundary,
} from '../../utilities/planar/thresholdProjection';

/** Set either or both inclusive slice boundaries of a rectangle or circle
 * threshold ROI. Accept a world point or the coordinate on the ROI's axis.
 * Position its handles in the same undo step, even if it is off screen. */
export function setSliceRange(
  annotationUID: string,
  { start, end }: { start?: Boundary; end?: Boundary },
  {
    viewport,
    recordHistory = true,
  }: { viewport?: Types.IViewport; recordHistory?: boolean } = {}
): boolean {
  outsideBatch();
  const entry = annotationEntry(annotationUID);
  const target = { annotationUID };
  const result = viewport ? check(viewport, 'edit', target) : checkWrite(entry);
  if ('reason' in result) return rejectChange(result.reason, target, viewport);
  const record = entry.data() as Annotation;
  const { data, metadata } = record;
  const normal = metadata.viewPlaneNormal;
  if (
    !isThresholdRange(record) ||
    !normal?.some(Boolean) ||
    !data.handles?.points?.length
  )
    return false;
  const first = sliceCoordinate(
    start ?? (data.startCoordinate as Boundary),
    normal
  );
  const last = sliceCoordinate(end ?? (data.endCoordinate as Boundary), normal);
  if (
    !Number.isFinite(first) ||
    !Number.isFinite(last) ||
    (first === data.startCoordinate && last === data.endCoordinate)
  )
    return false;
  const memo = recordHistory && pendingAnnotationEdit(entry, viewport);
  data.startCoordinate = first;
  data.endCoordinate = last;
  placeRangeHandles(record, first, last);
  updateThresholdProjections(record);
  invalidateAnnotation(record);
  triggerAnnotationModified(record, viewport?.element);
  if (memo && memo.commitMemo())
    utilities.HistoryMemo.DefaultHistoryMemo.push(memo);
  return true;
}
