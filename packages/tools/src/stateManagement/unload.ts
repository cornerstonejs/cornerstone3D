import { eventTarget, triggerEvent } from '@cornerstonejs/core';
import type { Annotation } from '../types/AnnotationTypes';
import type {
  AnnotationTarget,
  CollectionTarget,
  SegmentationTarget,
} from '../display/types';
import { Events } from '../enums';
import { removeRecords } from './annotation/removeRecords';
import { defaultSegmentationStateManager } from './segmentation/SegmentationStateManager';
import { outsideBatch } from './batch';
import { selectInitialSegmentations } from '../display/evaluation';
import {
  collection,
  DEFAULT_COLLECTION,
  detach,
  getEntry,
  isCurrent,
  retireActions,
  type Entry,
} from './records';

function ownedAnnotations(root: Entry) {
  const records: Annotation[] = [];
  function visit(entry: Entry) {
    if (entry.target.annotationUID) records.push(entry.value as Annotation);
    for (const child of entry.children) visit(child);
  }
  visit(root);
  return records;
}

/** Internal session cleanup. An edit goes through removeSegmentation instead. */
export function releaseMask(entry: Entry) {
  if (!isCurrent(entry)) return;
  removeRecords(ownedAnnotations(entry));
  if (!isCurrent(entry)) return;
  detach(entry);
  defaultSegmentationStateManager.removeSegmentation(
    entry.target.segmentationId
  );
}

/**
 * End the lifetime of locally loaded data, including protected references.
 * Release only jobs, previews, presentation and undo steps that depend on
 * that data. Images and viewport configuration stay available for reuse.
 */
export function unload(
  target: CollectionTarget | SegmentationTarget | AnnotationTarget
): boolean {
  outsideBatch();
  const owner = getEntry(target);
  if (!owner) return false;
  if (
    target.segmentIndex !== undefined ||
    (target.annotationUID && !owner.parent?.target.collectionId)
  ) {
    throw new Error(
      'Unload a standalone annotation, segmentation or collection. Use a protected edit for a child.'
    );
  }
  if (target.collectionId) {
    const collectionId = target.collectionId;
    const records = ownedAnnotations(owner);
    const masks = [...owner.children].filter(
      (item) => item.target.segmentationId
    );
    removeRecords(records);
    for (const mask of masks) releaseMask(mask);
    detach(owner);
    if (collectionId === DEFAULT_COLLECTION) collection();
    retireActions([owner]);
    triggerEvent(eventTarget, Events.COLLECTION_REMOVED, {
      collectionId,
      annotationUIDs: records.map((record) => record.annotationUID),
      segmentationIds: masks.map((mask) => mask.target.segmentationId),
    });
  } else {
    if (target.segmentationId) releaseMask(owner);
    else removeRecords([owner.value as Annotation]);
    retireActions([owner]);
  }
  // Count once, after the full collection is gone. A transient last mask
  // during a multi-item unload must never become the brush target.
  if (target.collectionId || target.segmentationId)
    selectInitialSegmentations();
  return true;
}
