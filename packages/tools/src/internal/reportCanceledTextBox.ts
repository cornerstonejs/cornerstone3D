import { ChangeTypes } from '../enums';
import { triggerAnnotationModified } from '../stateManagement/annotation/helpers/state';
import type { Annotation } from '../types';

/**
 * Tells that a canceled drag moved the text box. It stays where the drag
 * brought it, so an application has to hear of it as after a release. An
 * invalidated annotation tells of itself with its next draw.
 */
export function reportCanceledTextBox(
  element: HTMLDivElement,
  editData: {
    annotation: Annotation;
    movingTextBox?: boolean;
    hasMoved?: boolean;
  }
): void {
  const { annotation, movingTextBox, hasMoved } = editData;
  if (movingTextBox && hasMoved && !annotation.invalidated) {
    triggerAnnotationModified(annotation, element, ChangeTypes.HandlesUpdated);
  }
}
