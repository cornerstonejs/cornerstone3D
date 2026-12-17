import { outsideBatch } from '../batch';
import { editFields } from '../../display/fieldEdit';
import type { Types } from '@cornerstonejs/core';
import { check } from '../../display/evaluation';
import { annotationEntry, checkWrite, rejectChange } from '../records';
import { ChangeTypes } from '../../enums';
import type { Annotation, AnnotationData } from '../../types/AnnotationTypes';
import { invalidateAnnotation } from './annotationState';
import { triggerAnnotationModified } from './helpers/state';

/** Patch top-level, cloneable tool data. Each supplied field is replaced as
 * a unit. Membership and segment bindings belong to the annotation store.
 * A history step only owns the fields this update changed. */
export function updateAnnotationData(
  annotationUID: string,
  patch: Partial<AnnotationData>,
  options: { viewport?: Types.IViewport; recordHistory?: boolean } = {}
): boolean {
  outsideBatch();
  const { viewport, recordHistory } = options;
  const entry = annotationEntry(annotationUID);
  const target = { annotationUID };
  const result = viewport ? check(viewport, 'edit', target) : checkWrite(entry);
  if ('reason' in result) return rejectChange(result.reason, target, viewport);
  const annotation = entry.data() as Annotation;
  const keys = Object.keys(patch);
  for (const key of keys) {
    if (
      ['segmentation', '__proto__', 'constructor', 'prototype'].includes(key)
    ) {
      throw new Error(
        'Cannot change annotation ownership through a data patch'
      );
    }
  }
  return editFields(
    entry,
    () => annotation.data,
    patch,
    recordHistory,
    (replay) => {
      invalidateAnnotation(annotation);
      triggerAnnotationModified(
        annotation,
        viewport?.isDestroyed ? undefined : viewport?.element,
        replay ? ChangeTypes.History : ChangeTypes.HandlesUpdated
      );
    }
  );
}
