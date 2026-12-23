import { getEnabledElement } from '@cornerstonejs/core';
import type { Annotation } from '../types';
import { annotationEntry, rejectChange } from '../stateManagement/records';
import { check } from './evaluation';

/** Call after the viewport filter. Transient records have no display entry. */
export function editableFinding(
  element: HTMLDivElement,
  annotation: Annotation
): boolean {
  const entry = annotationEntry(annotation.annotationUID);
  if (!entry) return !annotation.isLocked && annotation.isVisible !== false;
  const viewport = getEnabledElement(element)?.viewport;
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
