import { eventTarget, triggerEvent, type Types } from '@cornerstonejs/core';
import type { Annotation } from '../../types/AnnotationTypes';
import { check } from '../../display/evaluation';
import { annotationEntry, rejectChange } from '../../display/targets';
import { ChangeTypes, Events } from '../../enums';

/** A caller may prepare detached data before adding it. Never allow a
 * different record to borrow a live measurement's access by copying its UID. */
export function canMoveAnnotation(
  annotation: Annotation,
  viewport: Types.IViewport
) {
  const entry = annotationEntry(annotation.annotationUID);
  if (!entry) return !annotation.isLocked;
  if (entry.data() !== annotation)
    return rejectChange('noTarget', entry.target, viewport);
  const decision = check(viewport, 'edit', entry.target);
  return 'reason' in decision
    ? rejectChange(decision.reason, entry.target, viewport)
    : true;
}

export function moveRestriction(
  annotation: Annotation,
  reference: Types.ViewReference,
  point = reference?.planeRestriction?.point ?? reference?.cameraFocalPoint
) {
  const { metadata } = annotation;
  if (point && metadata.planeRestriction) {
    metadata.planeRestriction = {
      ...metadata.planeRestriction,
      point: [...point],
    };
  }
  if (reference?.cameraFocalPoint && metadata.cameraFocalPoint) {
    metadata.cameraFocalPoint = [...reference.cameraFocalPoint];
  }
}

export function notifyReferenceChange(
  annotation: Annotation,
  viewport: Types.IViewport
) {
  const entry = annotationEntry(annotation.annotationUID);
  if (entry) entry.revision++;
  annotation.invalidated = true;
  triggerEvent(eventTarget, Events.ANNOTATION_MODIFIED, {
    viewportId: viewport.id,
    renderingEngineId: viewport.renderingEngineId,
    changeType: ChangeTypes.MetadataReferenceModified,
    annotation,
  });
}
