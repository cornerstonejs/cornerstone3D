import {
  eventTarget,
  triggerEvent,
  getEnabledElement,
} from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { Annotation } from '../types/AnnotationTypes';
import { isToolState } from '../stateManagement/annotation/annotationIndex';
import { Events } from '../enums';
import type { AnnotationVisibilityChangeEventDetail } from '../types/EventTypes';
import {
  deselectAnnotation,
  isAnnotationSelected,
} from '../stateManagement/annotation/annotationSelection';
import {
  destination,
  eye,
  initialEye,
  modeFor,
  onSharedEyesChanged,
} from './settings';
import {
  allEntries,
  annotationEntry,
  assertId,
  attach,
  canReattach,
  collection,
  DEFAULT_COLLECTION,
  detach,
  getEntry,
  guard,
  register,
  rejectChange,
  segmentationEntry,
  onAttach,
  onDetach,
} from './targets';
import type { Entry } from './targets';
import type { SegmentTarget } from './types';

export type AnnotationOptions = {
  collectionId?: string;
  viewport?: Types.IViewport;
  readOnly?: boolean;
  /** Record an explicit import as a single undoable operation. */
  recordHistory?: boolean;
};

export function annotationOptions(
  selector?: HTMLDivElement | AnnotationOptions
): AnnotationOptions {
  if (!selector) return {};
  if (typeof selector !== 'object')
    throw new TypeError('Put FrameOfReferenceUID on annotation.metadata');
  if (selector instanceof HTMLDivElement)
    return { viewport: getEnabledElement(selector)?.viewport };
  return selector;
}

export function ownerOf(
  annotation: Annotation,
  options: AnnotationOptions
): Entry | undefined | false {
  const { viewport } = options;
  if (isToolState(annotation.metadata?.toolName)) return;
  const segment = (annotation.data?.segmentation ??
    annotation.metadata) as SegmentTarget;
  const segmentEntry =
    segment?.segmentationId && segment.segmentIndex
      ? getEntry({
          segmentationId: segment.segmentationId,
          segmentIndex: segment.segmentIndex,
        })
      : undefined;
  const linked = segment?.segmentationId;
  if (
    annotation.data?.segmentation &&
    (!linked || !segment.segmentIndex || !segmentationEntry(linked))
  ) {
    return rejectChange('noTarget', undefined, viewport);
  }
  const owner =
    segmentEntry ??
    (linked && segmentationEntry(linked)) ??
    annotationEntry(annotation.parentAnnotationUID);
  const requested = options.collectionId ?? annotation.collectionId;
  if (owner && requested && owner.collectionId !== requested) {
    throw new Error('A contour or child measurement must keep its owner');
  }
  const id =
    owner?.collectionId ??
    requested ??
    (viewport ? destination(viewport) : DEFAULT_COLLECTION);
  if (!id) return rejectChange('noDestination', undefined, viewport);
  const parent = owner ?? collection(assertId(id));
  if (viewport && modeFor(viewport, id) !== 'edit')
    return rejectChange('view', parent.target, viewport);
  return guard(parent) ? parent : false;
}

export function registerAnnotation(
  annotation: Annotation,
  owner?: Entry,
  readOnly = false
) {
  if (!owner) return;
  const { annotationUID } = annotation;
  const entry = register(
    { annotationUID },
    owner,
    () => annotation,
    !!annotation.isLocked,
    readOnly
  );
  initialEye(entry, annotation.isVisible);
  annotation.isVisible = eye(undefined, entry);
  return entry;
}

const retained = new WeakSet<Entry>();
export function keepForUndo(entry: Entry) {
  if (entry) retained.add(entry);
}

export function dropAnnotation(annotation: Annotation) {
  const entry = annotationEntry(annotation.annotationUID);
  if (entry?.data() === annotation) detach(entry, retained.has(entry));
}

/** A delete memo alone may reattach the original lifetime. */
export function restoreAnnotationEntry(entry: Entry) {
  if (!canReattach(entry))
    throw new Error('Cannot restore a replaced measurement');
  attach(entry);
  entry.revision++;
}

/** Changes to contours invalidate jobs on the enclosing segment and mask. */
function touchOwner(entry: Entry) {
  if (
    !entry.target.annotationUID ||
    !(entry.data() as Annotation).data?.segmentation
  )
    return;
  const segment = familyOwner(entry);
  if (!segment?.target.segmentIndex) return;
  segment.revision++;
  segment.parent.revision++;
}

/** Re-parent a hole without retiring the annotation or losing its undo history. */
export function moveAnnotation(entry: Entry, parent: Entry) {
  if (!entry || !parent || entry.parent === parent) return;
  touchOwner(entry);
  entry.parent?.children.delete(entry);
  entry.parent = parent;
  parent.children.add(entry);
  const owner = familyOwner(parent);
  function update(item: Entry) {
    const annotation = item.data() as Annotation;
    annotation.collectionId = owner.collectionId;
    if (annotation.data?.segmentation && owner.target.segmentIndex) {
      annotation.data.segmentation = {
        segmentationId: owner.target.segmentationId,
        segmentIndex: owner.target.segmentIndex,
      };
    }
    item.revision++;
    for (const child of item.children)
      if (child.target.annotationUID) update(child);
  }
  update(entry);
  touchOwner(entry);
}

export function familyOwner(entry?: Entry) {
  while (entry?.target.annotationUID) entry = entry.parent;
  return entry;
}

onAttach(touchOwner);
onDetach(touchOwner);

// Only the shared eye is mirrored to the 5.x field and event. A local eye
// cannot change selection, another viewport's style, or the data itself.
onSharedEyesChanged(() => {
  const detail: AnnotationVisibilityChangeEventDetail = {
    lastVisible: [],
    lastHidden: [],
    hidden: [],
  };
  for (const entry of allEntries()) {
    const uid = entry.target.annotationUID;
    if (!uid) continue;
    const annotation = entry.data() as Annotation;
    const visible = eye(undefined, entry);
    if (!visible) detail.hidden.push(uid);
    if (annotation.isVisible === visible) continue;
    annotation.isVisible = visible;
    if (!visible && isAnnotationSelected(uid)) deselectAnnotation(uid);
    (visible ? detail.lastVisible : detail.lastHidden).push(uid);
  }
  if (detail.lastVisible.length || detail.lastHidden.length) {
    triggerEvent(eventTarget, Events.ANNOTATION_VISIBILITY_CHANGE, detail);
  }
});
