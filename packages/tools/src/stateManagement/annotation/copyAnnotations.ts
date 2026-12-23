import { utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { Annotation } from '../../types/AnnotationTypes';
import type { CollectionTarget, SegmentTarget } from '../../display/types';
import { annotationEntry } from '../records';
import type { Entry } from '../records';
import { addAnnotations, getAnnotation } from './annotationState';
import { annotationPresence } from './annotationPresence';

type CopyOptions = CollectionTarget & {
  viewport?: Types.IViewport;
  recordHistory?: boolean;
};

/** Resolve complete families before allocating any new state in the store. */
export function cloneFamilies(
  uids: readonly string[],
  collectionId: string,
  segment?: SegmentTarget
) {
  const originals = new Map<string, Annotation>();
  const ids = new Map<string, string>();
  function include(id: string) {
    if (originals.has(id)) return;
    const source = getAnnotation(id);
    if (!source || !annotationEntry(id))
      throw new Error('Unknown measurement ' + id);
    if (
      !segment &&
      (source.data.segmentation || source.metadata.segmentationId)
    ) {
      throw new Error('Use segmentation.copySegment for segment findings');
    }
    originals.set(id, source);
    ids.set(id, utilities.uuidv4());
    if (source.parentAnnotationUID) include(source.parentAnnotationUID);
    for (const child of source.childAnnotationUIDs ?? []) include(child);
  }
  uids.forEach(include);
  const records = [...originals.values()].map((source) => {
    const clone = utilities.deepClone(source) as Annotation;
    clone.annotationUID = ids.get(source.annotationUID);
    clone.collectionId = collectionId;
    for (const hole of clone.data.contour?.holes ?? []) delete hole.holeId;
    clone.isLocked = clone.isSelected = clone.highlighted = false;
    clone.isVisible = true;
    delete clone.predecessorImageId;
    if (segment) clone.data.segmentation = { ...segment };
    if (source.parentAnnotationUID)
      clone.parentAnnotationUID = ids.get(source.parentAnnotationUID);
    if (source.childAnnotationUIDs)
      clone.childAnnotationUIDs = source.childAnnotationUIDs.map((id) =>
        ids.get(id)
      );
    return clone;
  });
  return { records, ids: uids.map((uid) => ids.get(uid)) };
}

/** For copySegment, which does not call `onRestored`. Its events therefore
 * still go out during the replay. */
export function copiedAnnotationsMemo(
  records: Annotation[],
  parent?: Entry
): Types.Memo {
  const memo = annotationPresence(records, true, parent);
  const { restoreMemo, onRestored } = memo;
  return Object.assign(memo, {
    restoreMemo(undo = true) {
      restoreMemo(undo);
      onRestored(undo);
    },
    onRestored: undefined,
  });
}

/** Copy even a signed-off source into an editable read. Returns the new UIDs in input order. */
export function copyAnnotations(
  uids: readonly string[],
  options: CopyOptions
): string[] | false {
  const { records, ids } = cloneFamilies(uids, options.collectionId);
  if (!records.length) return [];
  const added = addAnnotations(records, {
    viewport: options.viewport,
    collectionId: options.collectionId,
  });
  if (!added.length) return false;
  if (options.recordHistory)
    utilities.HistoryMemo.DefaultHistoryMemo.push(
      annotationPresence(records, true)
    );
  return ids;
}
