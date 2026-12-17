import { getAnnotation, forgetAnnotation, isGuide } from './annotationIndex';
import { dropAnnotation } from '../annotationStore';
import {
  deselectAnnotation,
  isAnnotationSelected,
} from './annotationSelection';
import { triggerAnnotationRemoved } from './helpers/state';
import type { Annotation } from '../../types/AnnotationTypes';

/** Internal commit after preflight. History already checked the entire action.
 * A removed root retains its family links for possible reattachment. */
export function removeRecords(
  roots: Annotation[],
  installReplacement?: () => void
) {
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
  const deselected: string[] = [];
  for (const item of ordered) {
    const id = item.annotationUID;
    const parent =
      item.parentAnnotationUID && getAnnotation(item.parentAnnotationUID);
    if (parent && !removed.has(parent)) {
      const index = parent.childAnnotationUIDs?.indexOf(id) ?? -1;
      if (index >= 0) parent.childAnnotationUIDs.splice(index, 1);
      parent.invalidated = true;
    }
    if (isAnnotationSelected(id)) {
      item.isSelected = false;
      deselected.push(id);
    }
    // The tool class may already have been unregistered during teardown.
    if (isGuide(item)) forgetAnnotation(item);
    else dropAnnotation(item);
  }
  // Selection and removal listeners can issue commands synchronously.
  // Do not expose an intermediate, empty selection during a restore.
  installReplacement?.();
  if (deselected.length) deselectAnnotation(deselected);
  for (const annotation of ordered) {
    triggerAnnotationRemoved({ annotation });
  }
}
