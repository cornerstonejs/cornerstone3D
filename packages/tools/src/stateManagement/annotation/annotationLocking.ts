import { annotationEntry, protectedBy } from '../../display/targets';
import { getAnnotation } from './annotationState';

/** Tools can also own transient records without a display entry. */
export function isAnnotationLocked(annotationUID: string): boolean {
  const entry = annotationEntry(annotationUID);
  return entry
    ? protectedBy(entry, 'locked') || protectedBy(entry, 'readOnly')
    : !!getAnnotation(annotationUID)?.isLocked;
}
