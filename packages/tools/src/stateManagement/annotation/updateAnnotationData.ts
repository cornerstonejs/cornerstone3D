import { utilities, type Types } from '@cornerstonejs/core';
import { isDrawing } from '../../display/drawing';
import { check } from '../../display/evaluation';
import { changePart, fieldsChange, type Field } from '../../display/fieldEdit';
import { ChangeTypes } from '../../enums';
import type { Annotation, AnnotationData } from '../../types/AnnotationTypes';
import {
  isThresholdRange,
  updateThresholdProjections,
} from '../../utilities/planar/thresholdProjection';
import { finishInterpolation } from '../../utilities/contours/interpolation/interpolationQueue';
import { outsideBatch } from '../batch';
import { performEdit } from '../editHistory';
import { annotationEntry, checkWrite, rejectChange } from '../records';
import { getAnnotation, invalidateAnnotation } from './annotationIndex';
import { captureShape } from './annotationShape';
import { DerivedContours } from './derivedContours';
import type { Cause } from './eventCause';
import { reportModified } from './helpers/state';
import { checkAndDefineTextBoxProperty } from './utilities/defineProperties';

const { deepClone, deepEqual } = utilities;

/** What `captureShape` restores, and what each drawing sets anew. */
const SHAPE = new Map([
  ['handles', ['points', 'textBox', 'activeHandleIndex']],
  ['contour', ['closed', 'holes', 'polyline', 'windingDirection']],
  ['spline', ['type', 'resolution', 'instance']],
]);
const SHAPE_FIELDS = ['label', 'text', 'startCoordinate', 'endCoordinate'];
const isObject = (value: unknown): value is object =>
  !!value && typeof value === 'object';

/** The changes beside the shape. A tool draws into its own fields, so compare
 * the others one by one. */
function otherFields(
  data: AnnotationData,
  patch: Partial<AnnotationData>,
  keys: string[]
): Field[] {
  const fields: Field[] = [];
  const isSpline = !!(data.spline || patch.spline);
  function add(path: string[], from: object, to: object, same?: Field['same']) {
    const key = path.at(-1);
    fields.push({
      path,
      before: deepClone(from[key]),
      after: deepClone(to[key]),
      added: !Object.hasOwn(from, key),
      removed: !Object.hasOwn(to, key),
      same,
    });
  }
  for (const key of keys) {
    if (SHAPE_FIELDS.includes(key)) continue;
    const [before, after] = [data[key], patch[key]];
    const owned = SHAPE.get(key);
    if (!owned) add([key], data, patch);
    else if (isObject(before) && isObject(after)) {
      for (const name of new Set(
        [before, after].flatMap((value) => Object.keys(value))
      )) {
        // The outline of a spline comes from its controls.
        const outline = ['polyline', 'windingDirection'].includes(name);
        if (
          (!owned.includes(name) || (outline && isSpline)) &&
          !deepEqual(before[name], after[name])
        )
          add([key, name], before, after);
      }
    } else if (key !== 'spline') add([key], data, patch, (a, b) => !a === !b);
  }
  return fields;
}

/** Patch top-level, cloneable tool data. Each supplied field is replaced as
 * a unit. Membership and segment bindings belong to the annotation store.
 * A history step only owns what this update changed. For a contour that is
 * also what interpolation derives from it. */
export function updateAnnotationData(
  annotationUID: string,
  patch: Partial<AnnotationData>,
  options: { viewport?: Types.IViewport; recordHistory?: boolean } = {}
): boolean {
  outsideBatch();
  const { viewport, recordHistory } = options;
  // Earlier drawings get their interpolated contours before this one changes.
  if (getAnnotation(annotationUID)?.data?.segmentation) finishInterpolation();
  const entry = annotationEntry(annotationUID);
  const target = { annotationUID };
  const result = viewport ? check(viewport, 'edit', target) : checkWrite(entry);
  if ('reason' in result) return rejectChange(result.reason, target, viewport);
  const annotation = entry.data() as Annotation;
  for (const key of Object.keys(patch)) {
    if (
      ['segmentation', '__proto__', 'constructor', 'prototype'].includes(key)
    ) {
      throw new Error(
        'Cannot change annotation ownership through a data patch'
      );
    }
  }
  const { data } = annotation;
  const keys = Object.keys(patch).filter(
    (key) => !deepEqual(data[key], patch[key])
  );
  if (!keys.length) return false;
  const next = deepClone(
    Object.fromEntries(keys.map((key) => [key, patch[key]]))
  );
  // Tools expect a text box on every annotation.
  if (keys.includes('handles')) checkAndDefineTextBoxProperty({ data: next });
  const reshaped = keys.some((key) => SHAPE.has(key));
  // A name changes no measurement, and must not replace what a report says.
  const isNote = keys.every((key) => key === 'label' || key === 'text');

  function apply() {
    Object.assign(annotation.data, deepClone(next));
    // The patch says where the range is, so it does not follow the handles.
    if (reshaped && isThresholdRange(annotation))
      updateThresholdProjections(annotation);
    // An edit by hand makes a generated contour one of the user.
    if (reshaped && annotation.autoGenerated) annotation.autoGenerated = false;
  }
  function tell(_undo: boolean, first?: boolean, cause?: Cause) {
    if (!isNote) invalidateAnnotation(annotation);
    reportModified(
      annotation,
      viewport?.isDestroyed ? undefined : viewport?.element,
      first ? ChangeTypes.HandlesUpdated : ChangeTypes.History,
      // Interpolation follows the shape, not a label.
      reshaped ? cause : 'settled'
    );
  }
  const step = {
    id: annotationUID,
    operationType: 'annotation',
    affected: [entry],
  };
  // What is set during a drawing is a part of it.
  if (!recordHistory || isDrawing(annotation)) {
    const part = { replay: apply, announce: () => tell(false, true) };
    performEdit({ ...step, parts: [part] }, false);
    return true;
  }
  const shape = captureShape(entry);
  const others = otherFields(data, next, keys);
  const part = changePart(
    [shape, fieldsChange(() => annotation.data, others)],
    () => {
      apply();
      shape.finish();
    },
    tell
  );
  performEdit({
    ...step,
    parts: [
      reshaped && data.segmentation
        ? new DerivedContours(() => [annotation]).joined(part, { notify: true })
        : part,
    ],
  });
  return true;
}
