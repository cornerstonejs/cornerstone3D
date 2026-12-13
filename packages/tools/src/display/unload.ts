import { triggerEvent, eventTarget, utilities } from '@cornerstonejs/core';
import { Events } from '../enums';
import {
  getAnnotations,
  removeAnnotation,
} from '../stateManagement/annotation/annotationState';
import { removeSegmentation } from '../stateManagement/segmentation/removeSegmentation';
import { collection, DEFAULT_COLLECTION, detach, getEntry } from './targets';
import type { CollectionTarget } from './types';

/** End the lifetime of a read, including read-only data, drafts and history.
 * The viewport's collection map is configuration and survives a reload. */
export function unload(target: CollectionTarget) {
  const { collectionId } = target;
  const owner = getEntry(target);
  if (!collectionId || !owner) return false;
  const annotationUIDs = getAnnotations({ collectionId }).map(
    (record) => record.annotationUID
  );
  const segmentationIds = [...owner.children]
    .map((entry) => entry.target.segmentationId)
    .filter(Boolean);
  utilities.HistoryMemo.DefaultHistoryMemo.clear();
  detach(owner);
  for (const uid of annotationUIDs) removeAnnotation(uid);
  for (const id of segmentationIds) removeSegmentation(id);
  if (collectionId === DEFAULT_COLLECTION) collection();
  triggerEvent(eventTarget, Events.COLLECTION_REMOVED, {
    collectionId,
    annotationUIDs,
    segmentationIds,
  });
  return true;
}
