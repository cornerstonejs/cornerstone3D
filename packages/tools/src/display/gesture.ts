import { getEnabledElement, type Types } from '@cornerstonejs/core';
import type { Annotation } from '../types';
import { annotationEntry, rejectChange } from '../stateManagement/records';
import { check } from './evaluation';

let canMoveMarker = (_viewport: Types.IViewport, _annotationUID: string) =>
  true;
/** The open masks say which of their markers can move. */
export function guardMarkers(callback: typeof canMoveMarker) {
  canMoveMarker = callback;
}

/** Call after the viewport filter. Transient records have no display entry. */
export function editableFinding(
  element: HTMLDivElement,
  annotation: Annotation
): boolean {
  const entry = annotationEntry(annotation.annotationUID);
  const viewport = getEnabledElement(element)?.viewport;
  if (!entry)
    return (
      !annotation.isLocked &&
      annotation.isVisible !== false &&
      (!viewport || canMoveMarker(viewport, annotation.annotationUID))
    );
  return (
    !!viewport &&
    entry.data() === annotation &&
    check(viewport, 'edit', entry.target).allowed
  );
}

/** A pane in view mode shows its findings and navigates. The pointer neither
 * selects nor edits one there. `setAnnotationSelected` still selects. */
export function canEditAnnotation(
  element: HTMLDivElement,
  annotation: Annotation
): boolean {
  const entry = annotationEntry(annotation.annotationUID);
  if (!entry) return true;
  const viewport = getEnabledElement(element)?.viewport;
  if (!viewport || entry.data() !== annotation) return false;
  const result = check(viewport, 'edit', entry.target);
  return 'reason' in result
    ? rejectChange(result.reason, entry.target, viewport)
    : true;
}
