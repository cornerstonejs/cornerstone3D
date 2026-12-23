import {
  isErasable,
  isToolState,
  queryGuides,
  getAnnotation,
  getAllAnnotations,
  matches,
  queryRecords,
  isQueryObject,
  invalidateAnnotation,
} from './annotationIndex';
import { isDrawing } from '../../display/drawing';
import { shownOnReplay } from './annotationEdit';
import { DerivedContours } from './derivedContours';
import { stageAnnotations } from './stageAnnotations';
import { copyFreshness } from './resultFreshness';
import { performEdit, type Presence } from '../editHistory';
import { segmentRow } from '../segmentation/segmentRow';
import { triggerSegmentationModified } from '../segmentation/triggerSegmentationEvents';
import type { Cause } from './eventCause';
import { finishInterpolation } from '../../utilities/contours/interpolation/interpolationQueue';
import { check } from '../../display/evaluation';
import { rejectChange, retireActions } from '../records';
import {
  validateRegion,
  initializeHoles,
} from '../../utilities/contours/region';
import { outsideBatch } from '../batch';
import type { Types } from '@cornerstonejs/core';
import { presencePart, type PresencePart } from './annotationPresence';
import { removeRecords } from './removeRecords';
import { utilities as csUtils } from '@cornerstonejs/core';
import type { Annotations, Annotation } from '../../types/AnnotationTypes';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import type {
  AnnotationQuery,
  AnnotationSnapshot,
} from '../../types/AnnotationTypes';
import { triggerAnnotationsAdded } from './helpers/state';

import {
  familyOwner,
  moveAnnotation,
  registerAnnotation,
} from '../annotationStore';
import type { AnnotationOptions } from '../annotationStore';
import {
  annotationEntry,
  assertId,
  collection,
  destinationEntry,
  guard,
} from '../records';

/** Return stored annotations, independent of any pane, slice or visibility. */
function getAnnotations(query: AnnotationQuery = {}): Annotations {
  if (arguments.length > 1)
    throw new TypeError(
      'Use getAnnotations({ toolName, FrameOfReferenceUID }) for stored data'
    );
  return queryRecords(query);
}

/**
 * Removes the association between the annotation passed as parameter and its
 * parent in case it has one.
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
 * An annotation can have one parent and multiple children. Contours store
 * cutouts on the region itself. Use its live contour handle to edit holes.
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
  if (parentAnnotation.data?.contour || childAnnotation.data?.contour)
    throw new Error(
      'Use annotation.get(uid).contour.addHole for a contour hole'
    );
  if (childAnnotation.parentAnnotationUID === parentUID) return false;
  const parent = annotationEntry(parentUID);
  const child = annotationEntry(childUID);
  if (!parent || !child) return false;
  if (familyOwner(parent) !== familyOwner(child)) {
    throw new Error('A child must belong to the same segment as its parent');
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
 * associated in a parent/child way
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
 * associated in a parent/child way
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
  const staged = stageAnnotations(annotations, selector);
  if (!staged) return [];
  if (staged.recordHistory) recordInsertion(annotations, staged, batch);
  else {
    staged.commit();
    staged.announce(batch);
  }
  return staged.ids;
}

/** Undo also takes back the segments that came with the contours. */
function recordInsertion(
  records: Annotations,
  staged: ReturnType<typeof stageAnnotations>,
  batch: boolean
) {
  const rows = staged
    .newSegments()
    .map((target) => segmentRow(destinationEntry(target)));
  const masks = new Map(
    rows.map(({ item: { entry } }) => {
      const mask = entry.parent.data() as Segmentation;
      return [entry.parent, mask.activeSegmentIndex];
    })
  );
  /** The first contour selects its segment when none is selected. */
  function select(undo: boolean) {
    for (const { absent, item } of rows) {
      const { parent, target } = item.entry;
      const mask = parent.data() as Segmentation;
      if (!undo) mask.activeSegmentIndex ??= target.segmentIndex;
      else if (absent && mask.activeSegmentIndex === target.segmentIndex)
        mask.activeSegmentIndex = masks.get(parent);
    }
  }
  const contours = records.filter((record) => record.data?.segmentation);
  let added: PresencePart;
  const insertion = {
    check: (undo: boolean, presence?: Presence) => added.check(undo, presence),
    replay(undo: boolean, first?: boolean) {
      if (!undo) for (const row of rows) row.insert();
      if (first) {
        try {
          staged.commit();
        } catch (error) {
          for (const row of rows) row.remove();
          throw error;
        }
        const owners = rows.map(({ item }) => item.entry);
        added = presencePart(records, true, ...owners);
      } else added.replay(undo);
      if (undo) for (const row of rows) row.remove();
      select(undo);
    },
    announce(undo: boolean, first?: boolean, cause?: Cause) {
      if (first) staged.announce(batch);
      else added.announce(undo, first, cause);
      for (const { target } of masks.keys())
        triggerSegmentationModified(target.segmentationId);
    },
  };
  performEdit({
    id: staged.ids[0],
    operationType: 'annotation',
    items: rows.map(({ item }) => item),
    affected: [],
    owned: () => added.entries,
    parts: [
      // Without this contour its neighbours get no others between them.
      contours.length
        ? new DerivedContours(() => contours).joined(insertion, {
            notify: true,
          })
        : insertion,
    ],
  });
}

function isMeasurement(a: Annotation) {
  return (
    !!a.collectionId &&
    !a.data?.segmentation &&
    !a.metadata?.segmentationId &&
    !isToolState(a.metadata?.toolName)
  );
}

function cloneRecords(records: Annotations): Annotations {
  const clones = csUtils.deepClone(records) as Annotations;
  records.forEach((record, i) => record && copyFreshness(record, clones[i]));
  return clones;
}

/** Keep the selector even for an empty snapshot. Restore must know what
 * to replace after the user creates another measurement. */
function save(selector: AnnotationQuery = {}): AnnotationSnapshot {
  const measurements = queryRecords(selector).filter(isMeasurement);
  return {
    selector: { ...selector },
    records: cloneRecords(measurements),
  };
}

/** Refuse the whole restore before retiring any item or its history. */
function restore(snapshot: AnnotationSnapshot): boolean {
  outsideBatch();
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
  const records = cloneRecords(snapshot.records);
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
    try {
      validateRegion(record);
    } catch {
      return false;
    }
    initializeHoles(record);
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
  outsideBatch();
  const record = annotationUID && getAnnotation(annotationUID);
  // Earlier drawings get their interpolated contours before this one goes.
  if (record?.data?.segmentation) finishInterpolation();
  if (!record || !canRemove(record)) return false;
  const entry = annotationEntry(annotationUID);
  if (entry && options.viewport) {
    const result = check(options.viewport, 'delete', entry.target);
    if ('reason' in result)
      return rejectChange(result.reason, entry.target, options.viewport);
  }
  if (options.recordHistory && entry && !isDrawing(record)) {
    const presence = presencePart([record], false);
    // Without this contour its neighbours get other contours between them.
    const part = record.data?.segmentation
      ? new DerivedContours(() => [record]).joined(presence, { notify: true })
      : presence;
    performEdit({
      id: annotationUID,
      operationType: 'annotation',
      affected: [],
      owned: () => presence.entries,
      parts: [shownOnReplay(part, record, options.viewport)],
    });
    return true;
  }
  removeRecords([record]);
  if (entry) retireActions([entry]);
  return true;
}

/** Unload all annotations, including protected data, and release history.
 * Magnifying glasses go too. Crosshairs and other tool state stay. */
function removeAllAnnotations(): void {
  outsideBatch();
  const records = getAllAnnotations();
  const entries = records.map((item) => annotationEntry(item.annotationUID));
  const placed = queryGuides({}).filter((item) =>
    isErasable(item.metadata.toolName)
  );
  removeRecords([...records, ...placed]);
  retireActions(entries, 'annotations');
}

/** Preflight every matching family. An empty query matches the whole store. */
function removeAnnotations(
  query: AnnotationQuery,
  options: { viewport?: Types.IViewport } = {}
): boolean {
  outsideBatch();
  if (
    arguments.length > 2 ||
    !isQueryObject(options) ||
    Reflect.ownKeys(options).some(
      (key) => key !== 'viewport' || !options.viewport
    )
  )
    throw new TypeError('Use removeAnnotations(query, { viewport })');
  const records = queryRecords(query);
  if (!records.length) return false;
  const { viewport } = options;
  for (const record of records) {
    if (!canRemove(record)) return false;
    if (viewport) {
      const target = { annotationUID: record.annotationUID };
      const result = check(viewport, 'delete', target);
      if ('reason' in result)
        return rejectChange(result.reason, target, viewport);
    }
  }
  const entries = records
    .map((item) => annotationEntry(item.annotationUID))
    .filter(Boolean);
  removeRecords(records);
  retireActions(entries);
  return true;
}

export {
  getAllAnnotations,
  getAnnotations,
  getParentAnnotation,
  getChildAnnotations,
  clearParentAnnotation,
  addChildAnnotation,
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
