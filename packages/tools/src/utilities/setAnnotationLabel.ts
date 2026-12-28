import { isDrawing } from '../display/drawing';
import { editFields } from '../display/fieldEdit';
import type { Annotation } from '../types/AnnotationTypes';
import { triggerAnnotationModified } from '../stateManagement/annotation/helpers/state';
import { annotationEntry, guard } from '../stateManagement/records';
import { ChangeTypes } from '../enums';

/** Change a label on the live annotation. A delayed dialog for a removed
 * finding must never write into a replacement, including one with the same UID. */
export default function setAnnotationLabel(
  annotation: Annotation,
  element: HTMLDivElement | undefined,
  updatedLabel: string,
  options: { recordHistory?: boolean } = {}
): boolean {
  const entry = annotation && annotationEntry(annotation.annotationUID);
  if (!entry || entry.data() !== annotation || !guard(entry)) return false;
  return editFields(
    entry,
    () => annotation.data,
    { label: updatedLabel },
    // A label that is set during a drawing is a part of it.
    options.recordHistory && !isDrawing(annotation),
    () =>
      triggerAnnotationModified(annotation, element, ChangeTypes.LabelChange)
  );
}
