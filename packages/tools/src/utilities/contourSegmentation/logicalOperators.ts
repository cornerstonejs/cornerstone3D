import {
  getEntry,
  rejectChange,
  segmentationEntry,
} from '../../display/targets';
import { describe } from '../../display/evaluation';
import { scopeContext, segmentationPlace } from '../../display/scope';
import type { SegmentTarget, SegmentationTarget } from '../../display/types';
import type { Segment, Segmentation } from '../../types';
import { copySegment } from '../../stateManagement/segmentation/copySegment';
import {
  contours,
  editable,
  removeContours,
  type ContourEditOptions,
} from '../../stateManagement/segmentation/utilities/contourEdits';
import { BooleanOp } from './clipperBooleanOps';
import { combineContours } from './combineContours';
import { replaceContours } from './replaceContours';

export type SegmentInfo = SegmentTarget;
export type OperatorOptions = (SegmentTarget | SegmentationTarget) &
  ContourEditOptions &
  Partial<Pick<Segment, 'label' | 'color'>>;
export enum LogicalOperation {
  Union,
  Subtract,
  Intersect,
  XOR,
  Copy,
  Delete,
}

/** The inputs can be read-only. Only the result is edited. Omit its index to
 * create a segment. Reusing an input replaces the changed planes in place. */
function operation(op: BooleanOp) {
  return (
    a: SegmentInfo,
    b: SegmentInfo,
    options: OperatorOptions
  ): number | false => {
    const { segmentationId, viewport } = options;
    const destination = segmentationEntry(segmentationId);
    if (!destination)
      return rejectChange('noTarget', { segmentationId }, viewport);
    const context = viewport && scopeContext(viewport);
    const mask = destination.data() as Segmentation;
    const frames = new Set<string>();
    for (const input of [a, b]) {
      const entry = getEntry(input);
      if (!entry) return rejectChange('noTarget', input, viewport);
      if (context && !describe(context, entry).eligible)
        return rejectChange('scope', input, viewport);
      const frame = segmentationPlace(
        entry.parent.data() as Segmentation
      ).FrameOfReferenceUID;
      if (frame) frames.add(frame);
    }
    const frame = segmentationPlace(mask).FrameOfReferenceUID;
    if (frame) frames.add(frame);
    if (frames.size > 1)
      return rejectChange('frameOfReference', { segmentationId }, viewport);

    const segmentIndex =
      options.segmentIndex ??
      Math.max(0, ...Object.keys(mask.segments).map(Number)) + 1;
    const target = { segmentationId, segmentIndex };
    const existing = getEntry(target);
    if (!editable(existing ? target : { segmentationId }, viewport))
      return false;
    const replace =
      existing === getEntry(a)
        ? 'a'
        : existing === getEntry(b)
          ? 'b'
          : undefined;
    const first = contours(a, viewport);
    const second = contours(b, viewport);
    for (const item of [...first, ...second]) {
      const uid = item.metadata.FrameOfReferenceUID;
      if (uid) frames.add(uid);
    }
    if (frames.size > 1)
      return rejectChange('frameOfReference', target, viewport);
    const { removed, added } = combineContours(
      first,
      second,
      op,
      target,
      replace
    );
    return replaceContours(target, removed, added, options);
  };
}

export const add = operation(BooleanOp.Union);
export const subtract = operation(BooleanOp.Difference);
export const intersect = operation(BooleanOp.Intersection);
export const xor = operation(BooleanOp.Xor);

export function copy(from: SegmentInfo, options: OperatorOptions) {
  const {
    segmentationId,
    segmentIndex,
    color,
    label,
    viewport,
    recordHistory,
  } = options;
  return copySegment({
    from,
    to: { segmentationId, segmentIndex },
    color,
    label,
    viewport,
    recordHistory,
  });
}

export function deleteOperation(
  target: SegmentInfo,
  options: ContourEditOptions = {}
) {
  return (
    editable(target, options.viewport) &&
    removeContours(
      target,
      contours(target, options.viewport).filter(
        (item) => !item.parentAnnotationUID
      ),
      options
    )
  );
}
