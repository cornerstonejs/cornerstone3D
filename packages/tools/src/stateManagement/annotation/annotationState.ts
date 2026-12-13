import {
  drawingViewport,
  isToolState,
  getAnnotation,
  getAllAnnotations,
  matches,
  queryRecords,
  recordsForElement,
  storeAnnotation,
  invalidateAnnotation,
} from './annotationIndex';
import { ensureContourOwner } from '../../display/segmentationStore';
import { isDrawing } from '../../display/drawing';
import { navigateOnReplay } from './annotationEdit';
import { check } from '../../display/evaluation';
import { rejectChange } from '../../display/targets';
import type { Types } from '@cornerstonejs/core';
import { annotationPresence } from './annotationPresence';
import { removeRecords } from './removeRecords';
import {
  utilities as csUtils,
  getEnabledElement,
  metaData,
} from '@cornerstonejs/core';
import type { Annotations, Annotation } from '../../types/AnnotationTypes';
import type {
  AnnotationQuery,
  MeasurementSnapshot,
} from '../../types/AnnotationTypes';
import {
  triggerAnnotationAddedForElement,
  triggerAnnotationsAdded,
  triggerAnnotationAddedForFOR,
} from './helpers/state';

import {
  annotationOptions,
  familyOwner,
  moveAnnotation,
  ownerOf,
  registerAnnotation,
} from '../../display/annotationStore';
import type { AnnotationOptions } from '../../display/annotationStore';
import {
  annotationEntry,
  assertId,
  collection,
  guard,
} from '../../display/targets';
import type { Entry } from '../../display/targets';
import type { SegmentTarget } from '../../display/types';
import { filterFindings } from '../../display/evaluation';
import { isAnnotationSelected } from './annotationSelection';

/** Query stored data by fields. The element form is for a drawing tool
 * and applies the same scope and presentation checks as the viewport. */
function getAnnotations(query?: AnnotationQuery): Annotations;
function getAnnotations(toolName: string, element: HTMLDivElement): Annotations;
function getAnnotations(
  query: AnnotationQuery | string = {},
  element?: HTMLDivElement
) {
  return select(query, element);
}

function select(query: AnnotationQuery | string, element?: HTMLDivElement) {
  if (typeof query !== 'string') return queryRecords(query);
  const { items, viewport } = recordsForElement(query, element);
  return viewport ? filterFindings(viewport, items) : items;
}

/**
 * Removes the association between the annotation passed as parameter and its
 * parent in case it has one (eg: contour holes).
 * @param annotation - Annotation
 */
function clearParentAnnotation(annotation: Annotation): boolean {
  const { annotationUID: childUID, parentAnnotationUID } = annotation;

  if (!parentAnnotationUID) return false;

  const entry = annotationEntry(childUID);
  if (entry && (entry.data() !== annotation || !guard(entry))) return false;
  const parentAnnotation = getAnnotation(parentAnnotationUID);
  const childUIDIndex =
    parentAnnotation?.childAnnotationUIDs?.indexOf(childUID) ?? -1;
  if (childUIDIndex < 0) return false;

  parentAnnotation.childAnnotationUIDs.splice(childUIDIndex, 1);
  annotation.parentAnnotationUID = undefined;
  moveAnnotation(entry, familyOwner(entry));
  return true;
}

/**
 * Creates a parent/child association between annotations.
 * A annotation may have only one parent and multiple children (eg: a contour
 * may have multiple holes in it).
 * @param parentAnnotation - Parent annotation
 * @param childAnnotation - Child annotation
 */
function addChildAnnotation(
  parentAnnotation: Annotation,
  childAnnotation: Annotation
): boolean {
  const { annotationUID: parentUID } = parentAnnotation;
  const { annotationUID: childUID } = childAnnotation;

  if (
    parentAnnotation.collectionId &&
    childAnnotation.collectionId &&
    parentAnnotation.collectionId !== childAnnotation.collectionId
  ) {
    throw new Error('A child measurement must belong to its parent collection');
  }
  if (childAnnotation.parentAnnotationUID === parentUID) return false;
  const parent = annotationEntry(parentUID);
  const child = annotationEntry(childUID);
  if (parent && child && familyOwner(parent) !== familyOwner(child)) {
    throw new Error('A hole must belong to the same segment as its parent');
  }
  for (let item = parent; item; item = item.parent) {
    if (item === child) throw new Error('Cyclic annotation family');
  }
  if (
    (parent && (parent.data() !== parentAnnotation || !guard(parent))) ||
    (child && (child.data() !== childAnnotation || !guard(child)))
  )
    return false;
  if (
    childAnnotation.parentAnnotationUID &&
    !clearParentAnnotation(childAnnotation)
  )
    return false;

  if (!parentAnnotation.childAnnotationUIDs) {
    parentAnnotation.childAnnotationUIDs = [];
  }

  // Check if it is already a child
  if (parentAnnotation.childAnnotationUIDs.includes(childUID)) return false;

  parentAnnotation.childAnnotationUIDs.push(childUID);
  childAnnotation.parentAnnotationUID = parentUID;
  moveAnnotation(child, parent);
  return true;
}

/**
 * Returns the parent annotation of a given one since annotations can be
 * associated in a parent/child way (eg: polyline holes)
 * @param annotation - Annotation
 * @returns Parent annotation
 */
function getParentAnnotation(annotation: Annotation): Annotation | undefined {
  return annotation.parentAnnotationUID
    ? getAnnotation(annotation.parentAnnotationUID)
    : undefined;
}

/**
 * Returns all children annotation of a given one since annotations can be
 * associated in a parent/child way (eg: polyline holes)
 * @param annotation - Annotation
 * @returns Child annotations
 */
function getChildAnnotations(annotation: Annotation) {
  return (
    annotation.childAnnotationUIDs?.map((childAnnotationUID) =>
      getAnnotation(childAnnotationUID)
    ) ?? []
  );
}

/** Add a measurement or a contour. An element supplies the originating
 * viewport. Use options to choose a collection or make a read-only import. */
function addAnnotation(
  annotation: Annotation,
  selector?: HTMLDivElement | AnnotationOptions
): string | undefined {
  return insert([annotation], selector, false)[0];
}

/** Validate the entire batch before inserting or publishing any object. */
function addAnnotations(
  annotations: Annotations,
  selector?: HTMLDivElement | AnnotationOptions
): string[] {
  return insert(annotations, selector, true);
}

function insert(
  annotations: Annotations,
  selector: HTMLDivElement | AnnotationOptions | undefined,
  batch: boolean
): string[] {
  const options = annotationOptions(selector);
  const element =
    selector instanceof HTMLDivElement ? selector : options.viewport?.element;
  const enabled = !!element && getEnabledElement(element);
  if (
    (selector instanceof HTMLDivElement && !enabled) ||
    options.viewport?.isDestroyed ||
    (options.viewport && enabled && enabled.viewport !== options.viewport)
  ) {
    rejectChange('noDestination', undefined, options.viewport);
    return [];
  }

  const ids = new Set<string>();
  const prepared: { annotation: Annotation; id: string; owner?: Entry }[] = [];
  for (const annotation of annotations) {
    const id = assertId(annotation.annotationUID ?? csUtils.uuidv4());
    if (ids.has(id) || annotationEntry(id) || getAnnotation(id)) {
      throw new Error('Duplicate annotation UID ' + id);
    }
    ids.add(id);
    assertId(annotation.metadata?.toolName);
    if (annotation.metadata?.FrameOfReferenceUID)
      assertId(annotation.metadata.FrameOfReferenceUID);
    const metadata = annotation.metadata;
    if (
      metadata.referencedImageId &&
      !metadata.FrameOfReferenceUID &&
      metaData?.get
    ) {
      const plane = metaData.get(
        'imagePlaneModule',
        metadata.referencedImageId
      );
      if (plane?.frameOfReferenceUID)
        metadata.FrameOfReferenceUID = plane.frameOfReferenceUID;
    }
    if (!metadata.FrameOfReferenceUID && !metadata.referencedImageId && enabled)
      metadata.FrameOfReferenceUID = enabled.FrameOfReferenceUID;
    const owner = ownerOf(annotation, options);
    if (owner === false) return [];
    prepared.push({ annotation, id, owner });
  }
  const pending = new Map(prepared.map((item) => [item.id, item]));
  const ordered: typeof prepared = [];
  const visiting = new Set<string>();
  function visit(id: string) {
    const item = pending.get(id);
    if (!item) return;
    if (visiting.has(id)) throw new Error('Cyclic annotation family');
    visiting.add(id);
    const parentId = item.annotation.parentAnnotationUID;
    if (parentId) {
      const parent = preparedById.get(parentId);
      const current = annotationEntry(parentId);
      if (current && !guard(current)) return false;
      const owner = parent?.owner ?? familyOwner(current);
      if (owner && owner !== item.owner && current !== item.owner) {
        throw new Error('A hole must keep its parent collection and segment');
      }
      if (visit(parentId) === false) return false;
    }
    pending.delete(id);
    ordered.push(item);
  }
  const preparedById = new Map(pending);
  for (const id of ids) if (visit(id) === false) return [];

  for (const item of ordered) {
    const segment = item.annotation.data?.segmentation as SegmentTarget;
    if (
      segment &&
      item.owner?.target.segmentationId &&
      !item.owner.target.segmentIndex
    ) {
      item.owner = ensureContourOwner(item.owner, segment.segmentIndex);
    }
  }
  for (const { annotation, id, owner } of ordered) {
    annotation.annotationUID = id;
    if (options.viewport)
      drawingViewport.set(annotation, new WeakRef(options.viewport));
    annotation.isSelected = isAnnotationSelected(id);
    if (owner) annotation.collectionId = owner.collectionId;
    else delete annotation.collectionId;
    storeAnnotation(annotation);
    registerAnnotation(
      annotation,
      annotationEntry(annotation.parentAnnotationUID) ?? owner,
      options.readOnly
    );
  }
  if (options.recordHistory && ordered.some((item) => item.owner)) {
    csUtils.HistoryMemo.DefaultHistoryMemo.push(
      annotationPresence(annotations, true)
    );
  }
  if (batch) triggerAnnotationsAdded(annotations);
  else
    for (const { annotation } of prepared) {
      if (enabled) triggerAnnotationAddedForElement(annotation, element);
      else triggerAnnotationAddedForFOR(annotation);
    }
  return [...ids];
}

function isMeasurement(a: Annotation) {
  return (
    !!a.collectionId &&
    !a.data?.segmentation &&
    !a.metadata?.segmentationId &&
    !isToolState(a.metadata?.toolName)
  );
}

/** Keep the selector even for an empty snapshot. Restore must know what
 * to replace after the user creates another measurement. */
function save(selector: AnnotationQuery = {}): MeasurementSnapshot {
  const measurements = queryRecords(selector).filter(isMeasurement);
  return {
    selector: { ...selector },
    records: csUtils.deepClone(measurements) as Annotations,
  };
}

/** Refuse the whole restore before retiring any item or its history. */
function restore(snapshot: MeasurementSnapshot): boolean {
  const { selector } = snapshot;
  const current = queryRecords(selector).filter(isMeasurement);
  if (selector.collectionId && !guard(collection(selector.collectionId)))
    return false;
  if (!current.every((record) => canRemove(record))) return false;
  const replaceable = new Set(current.map((a) => a.annotationUID));
  if (
    current.some(
      (record) =>
        (record.parentAnnotationUID &&
          !replaceable.has(record.parentAnnotationUID)) ||
        record.childAnnotationUIDs?.some((id) => !replaceable.has(id))
    )
  )
    return false;
  const ids = new Set<string>();
  const records = csUtils.deepClone(snapshot.records) as Annotations;
  for (const record of records) {
    const uid = record?.annotationUID;
    if (
      !uid ||
      !record.metadata?.toolName ||
      !record.data ||
      ids.has(uid) ||
      !isMeasurement(record) ||
      !matches(record, selector) ||
      (getAnnotation(uid) && !replaceable.has(uid))
    )
      return false;
    if (!guard(collection(assertId(record.collectionId)))) return false;
    assertId(uid);
    assertId(record.metadata.toolName);
    if (record.metadata.FrameOfReferenceUID)
      assertId(record.metadata.FrameOfReferenceUID);
    ids.add(uid);
  }
  const byId = new Map(records.map((a) => [a.annotationUID, a]));
  const checked = new Set<string>();
  const ordered: Annotations = [];
  for (const record of records) {
    const children = record.childAnnotationUIDs ?? [];
    if (
      new Set(children).size !== children.length ||
      children.some(
        (child) => byId.get(child)?.parentAnnotationUID !== record.annotationUID
      )
    )
      return false;
    const chain = new Set<string>();
    let item = record;
    while (item && !checked.has(item.annotationUID)) {
      if (chain.has(item.annotationUID)) return false;
      chain.add(item.annotationUID);
      if (!item.parentAnnotationUID) break;
      const parent = byId.get(item.parentAnnotationUID);
      if (
        parent?.collectionId !== item.collectionId ||
        !parent.childAnnotationUIDs?.includes(item.annotationUID)
      )
        return false;
      item = parent;
    }
    for (const uid of [...chain].reverse()) {
      checked.add(uid);
      ordered.push(byId.get(uid));
    }
  }
  // The preflight above validated complete families. Install parents first,
  // before any observer of the old records can act on the new selection.
  removeRecords(current, () => {
    for (const record of ordered) {
      record.isSelected = false;
      storeAnnotation(record);
      registerAnnotation(
        record,
        annotationEntry(record.parentAnnotationUID) ??
          collection(record.collectionId)
      );
    }
  });
  triggerAnnotationsAdded(records);
  return true;
}

function getNumberOfAnnotations(query?: AnnotationQuery): number;
function getNumberOfAnnotations(
  toolName: string,
  element: HTMLDivElement
): number;
function getNumberOfAnnotations(
  query: AnnotationQuery | string = {},
  element?: HTMLDivElement
) {
  return select(query, element).length;
}

function canRemove(
  annotation: Annotation,
  visited = new Set<string>()
): boolean {
  if (!annotation) return true;
  if (visited.has(annotation.annotationUID)) return false;
  visited.add(annotation.annotationUID);
  const entry = annotationEntry(annotation.annotationUID);
  return (
    (!entry || guard(entry, true)) &&
    (annotation.childAnnotationUIDs ?? []).every((id) =>
      canRemove(getAnnotation(id), visited)
    )
  );
}

/** Remove an entire family. Set recordHistory to restore it in one undo step. */
function removeAnnotation(
  annotationUID: string,
  options: { recordHistory?: boolean; viewport?: Types.IViewport } = {}
): boolean {
  const record = annotationUID && getAnnotation(annotationUID);
  if (!record || !canRemove(record)) return false;
  const entry = annotationEntry(annotationUID);
  if (entry && options.viewport) {
    const result = check(options.viewport, 'delete', entry.target);
    if ('reason' in result)
      return rejectChange(result.reason, entry.target, options.viewport);
  }
  const memo =
    options.recordHistory && entry && !isDrawing(record)
      ? navigateOnReplay(
          annotationPresence([record], false),
          record,
          options.viewport
        )
      : undefined;
  removeRecords([record]);
  if (memo) csUtils.HistoryMemo.DefaultHistoryMemo.push(memo);
  return true;
}

/** Unload all annotations, including protected data, and release history. */
function removeAllAnnotations(): void {
  csUtils.HistoryMemo.DefaultHistoryMemo.clear();
  removeRecords(getAllAnnotations());
}

/** Preflight every matching family. An empty query matches the whole store. */
function removeAnnotations(query: AnnotationQuery): boolean;
function removeAnnotations(toolName: string, element: HTMLDivElement): boolean;
function removeAnnotations(
  query: AnnotationQuery | string,
  element?: HTMLDivElement
): boolean {
  const records = select(query, element);
  if (!records.length || !records.every((a) => canRemove(a))) return false;
  removeRecords(records);
  return true;
}

export {
  getAllAnnotations,
  getAnnotations,
  getParentAnnotation,
  getChildAnnotations,
  clearParentAnnotation,
  addChildAnnotation,
  getNumberOfAnnotations,
  addAnnotation,
  addAnnotations,
  save,
  restore,
  removeAnnotation,
  removeAnnotations,
  removeAllAnnotations,
  invalidateAnnotation,
  getAnnotation,
};
