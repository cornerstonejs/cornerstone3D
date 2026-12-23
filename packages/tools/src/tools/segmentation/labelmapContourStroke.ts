import type { Types } from '@cornerstonejs/core';
import { eventTarget } from '@cornerstonejs/core';
import type { Annotation } from '../../types';
import { Events } from '../../enums';
import { check } from '../../display/evaluation';
import { trackInteraction } from '../../display/interactions';
import {
  getEntry,
  isCurrent,
  rejectChange,
} from '../../stateManagement/records';
import { getActiveSegmentation } from '../../stateManagement/segmentation/getActiveSegmentation';
import { getActiveSegmentIndex } from '../../stateManagement/segmentation/getActiveSegmentIndex';
import { removeAnnotation } from '../../stateManagement/annotation/annotationState';
import {
  resolveOverwritePolicy,
  type OverwritePolicy,
} from '../../utilities/segmentation/overwritePolicy';

type Viewport = Types.IViewport;
type Stroke = {
  matches: (viewport: Viewport) => boolean;
  policy?: OverwritePolicy;
};
const strokes = new WeakMap<Annotation, Stroke>();

export function strokeTarget(viewport: Viewport) {
  const segmentationId = getActiveSegmentation(viewport)?.segmentationId;
  const segmentIndex = segmentationId && getActiveSegmentIndex(segmentationId);
  if (!segmentIndex) {
    rejectChange('noTarget', undefined, viewport);
    return;
  }
  const target = { segmentationId, segmentIndex };
  const result = check(viewport, 'paint', target);
  if ('reason' in result) {
    rejectChange(result.reason, target, viewport);
    return;
  }
  return target;
}

/** A trace belongs to a pane and a particular lifetime of its active segment.
 * It cannot follow a replacement, a new frame or a change of active mask. */
export function trackStroke(
  viewport: Viewport,
  annotation: Annotation,
  onComplete?: () => void
) {
  const target = strokeTarget(viewport);
  if (!target) {
    removeAnnotation(annotation.annotationUID);
    return;
  }
  const entry = getEntry(target);
  const group = viewport.getViewReference()?.dimensionGroupNumber;
  strokes.set(annotation, {
    matches: (pane) =>
      pane === viewport &&
      isCurrent(entry) &&
      pane.getViewReference()?.dimensionGroupNumber === group &&
      getActiveSegmentation(pane)?.segmentationId === target.segmentationId &&
      getActiveSegmentIndex(target.segmentationId) === target.segmentIndex &&
      check(pane, 'paint', target).allowed,
    // A trace that fills itself is one gesture, so the rule of its start holds.
    // The application fills any other trace later, with a call of its own.
    policy: onComplete
      ? resolveOverwritePolicy(entry?.parent, viewport)
      : undefined,
  });

  const complete = (evt: CustomEvent) => {
    if (evt.detail.annotation !== annotation) return;
    eventTarget.removeEventListener(Events.ANNOTATION_COMPLETED, complete);
    if (matchesStroke(annotation, viewport)) onComplete();
    else removeAnnotation(annotation.annotationUID);
  };
  const removed = (evt: CustomEvent) => {
    if (evt.detail.annotation !== annotation) return;
    strokes.delete(annotation);
    eventTarget.removeEventListener(Events.ANNOTATION_REMOVED, removed);
    eventTarget.removeEventListener(Events.ANNOTATION_COMPLETED, complete);
    done();
  };
  const done = trackInteraction({
    gesture: true,
    entry,
    viewport,
    dimensionGroupNumber: group,
    cancel: () => removeAnnotation(annotation.annotationUID),
  });
  eventTarget.addEventListener(Events.ANNOTATION_REMOVED, removed);
  if (onComplete)
    eventTarget.addEventListener(Events.ANNOTATION_COMPLETED, complete);
}

export function matchesStroke(
  annotation: Annotation,
  viewport: Viewport
): boolean {
  return strokes.get(annotation)?.matches(viewport) ?? false;
}

export function strokePolicy(annotation: Annotation) {
  return strokes.get(annotation)?.policy;
}
