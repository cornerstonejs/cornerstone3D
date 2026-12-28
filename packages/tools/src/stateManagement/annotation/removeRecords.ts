import { getAnnotation, forgetAnnotation, isGuide } from './annotationIndex';
import { dropAnnotation } from '../annotationStore';
import {
  deselectAnnotation,
  isAnnotationSelected,
} from './annotationSelection';
import { causedBy, type Cause } from './eventCause';
import { triggerAnnotationRemoved } from './helpers/state';
import type { Annotation } from '../../types/AnnotationTypes';

/** Take families out of the store after preflight, without a word. Call the
 * result once everything else has changed too. It tells everybody. A removed
 * root retains its family links for possible reattachment. */
export function detachRecords(roots: Annotation[]) {
  const removed = new Set<Annotation>();
  const visit = (item: Annotation) => {
    if (
      !item ||
      removed.has(item) ||
      getAnnotation(item.annotationUID) !== item
    )
      return;
    removed.add(item);
    for (const id of item.childAnnotationUIDs ?? []) visit(getAnnotation(id));
  };
  roots.forEach(visit);
  const ordered = [...removed].reverse();
  for (const item of ordered) {
    const id = item.annotationUID;
    const parent =
      item.parentAnnotationUID && getAnnotation(item.parentAnnotationUID);
    if (parent && !removed.has(parent)) {
      const index = parent.childAnnotationUIDs?.indexOf(id) ?? -1;
      if (index >= 0) parent.childAnnotationUIDs.splice(index, 1);
      parent.invalidated = true;
    }
    // The tool class may already have been unregistered during teardown.
    if (isGuide(item)) forgetAnnotation(item);
    else dropAnnotation(item);
  }
  return (cause?: Cause) => {
    const deselected = ordered.filter((item) =>
      isAnnotationSelected(item.annotationUID)
    );
    for (const item of deselected) item.isSelected = false;
    if (deselected.length)
      deselectAnnotation(deselected.map((item) => item.annotationUID));
    for (const annotation of ordered)
      triggerAnnotationRemoved(causedBy({ annotation }, cause));
  };
}

/** Selection and removal listeners can issue commands synchronously. Install
 * a replacement before they can see an intermediate, empty selection. */
export function removeRecords(
  roots: Annotation[],
  installReplacement?: () => void,
  cause?: Cause
) {
  const announce = detachRecords(roots);
  installReplacement?.();
  announce(cause);
}
