import {
  getEnabledElement,
  metaData,
  utilities as csUtils,
} from '@cornerstonejs/core';
import { segmentationOf } from '../../display/evaluation';
import type { SegmentTarget } from '../../display/types';
import type { Annotation, Annotations } from '../../types/AnnotationTypes';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import {
  initializeHoles,
  validateRegion,
} from '../../utilities/contours/region';
import { makePlace } from '../../utilities/segmentation/separateLayers';
import {
  annotationOptions,
  ownerOf,
  registerAnnotation,
  type AnnotationOptions,
} from '../annotationStore';
import { outsideBatch } from '../batch';
import {
  annotationEntry,
  assertId,
  destinationEntry,
  getEntry,
  rejectChange,
  targetKey,
  type Entry,
} from '../records';
import { keepDrawnRow } from '../segmentation/drawnRows';
import { ensureContourOwner } from '../segmentationStore';
import {
  drawingViewport,
  getAnnotation,
  isPaneElement,
} from './annotationIndex';
import { isAnnotationSelected } from './annotationSelection';
import {
  triggerAnnotationAddedForElement,
  triggerAnnotationAddedForFOR,
  triggerAnnotationsAdded,
} from './helpers/state';

/** Validate the whole batch before anything changes. `commit` stores it without
 * a word, and `announce` tells everybody once the rest of the edit is done. */
export function stageAnnotations(
  annotations: Annotations,
  selector?: HTMLDivElement | AnnotationOptions
) {
  outsideBatch();
  const options = annotationOptions(selector);
  const isElement = isPaneElement(selector);
  const element = isElement ? selector : options.viewport?.element;
  const enabled = !!element && getEnabledElement(element);
  if (
    (isElement && !enabled) ||
    options.viewport?.isDestroyed ||
    (options.viewport && enabled && enabled.viewport !== options.viewport)
  ) {
    rejectChange('noDestination', undefined, options.viewport);
    return;
  }

  const ids = new Set<string>();
  const prepared: { annotation: Annotation; id: string; owner?: Entry }[] = [];
  // The first real contour binds a source-free mask. Stage that choice so a
  // later invalid item cannot change an empty mask during a failed import.
  const frames = new Map<Segmentation, string>();
  for (const annotation of annotations) {
    const id = assertId(annotation.annotationUID ?? csUtils.uuidv4());
    if (ids.has(id) || annotationEntry(id) || getAnnotation(id)) {
      throw new Error('Duplicate annotation UID ' + id);
    }
    ids.add(id);
    validateRegion(annotation);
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
    if (owner === false) return;
    const frame = metadata.FrameOfReferenceUID;
    if (frame && annotation.data?.segmentation && owner) {
      const mask = segmentationOf(owner)?.data() as Segmentation;
      if (mask) {
        const contour = mask.representationData.Contour;
        const bound =
          frames.get(mask) ??
          mask.source?.FrameOfReferenceUID ??
          contour?.FrameOfReferenceUID;
        if (bound && bound !== frame)
          throw new Error('Contours must share one frame of reference');
        if (!bound && mask.sourceRepresentation === 'Contour')
          frames.set(mask, frame);
      }
    }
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
      if (visit(parentId) === false) return false;
      if (
        !parent?.annotation.childAnnotationUIDs?.includes(id) ||
        parent.owner !== item.owner
      )
        throw new Error(
          'Import a complete annotation family under the same owner'
        );
    }
    const children = item.annotation.childAnnotationUIDs ?? [];
    if (
      new Set(children).size !== children.length ||
      children.some(
        (child) =>
          preparedById.get(child)?.annotation.parentAnnotationUID !== id
      )
    )
      throw new Error('Invalid or missing child annotation');
    pending.delete(id);
    ordered.push(item);
  }
  const preparedById = new Map(pending);
  for (const id of ids) if (visit(id) === false) return;

  /** The segment that a contour needs and that does not exist yet. */
  function missingSegment({ annotation, owner }: (typeof prepared)[number]) {
    const segment = annotation.data?.segmentation as SegmentTarget;
    if (!segment || !owner?.target.segmentationId || owner.target.segmentIndex)
      return;
    const { segmentationId } = owner.target;
    return { segmentationId, segmentIndex: segment.segmentIndex };
  }

  /** Each segment that the batch creates, once. */
  const newSegments = () => [
    ...new Map(
      ordered
        .map(missingSegment)
        .filter(Boolean)
        .map((target) => [targetKey(target), target])
    ).values(),
  ];
  // A mask with a labelmap too needs a label for each of them. This throws
  // before anything changes when there is none.
  for (const target of newSegments())
    if (!getEntry(target)) makePlace(destinationEntry(target));

  return {
    ids: [...ids],
    newSegments,
    recordHistory:
      options.recordHistory &&
      !options.readOnly &&
      ordered.some((item) => item.owner),
    commit() {
      for (const item of ordered) {
        const target = missingSegment(item);
        if (!target) continue;
        const isNew = !getEntry(target);
        item.owner = ensureContourOwner(item.owner, target.segmentIndex);
        if (isNew) keepDrawnRow(item.annotation, item.owner);
      }
      for (const [mask, frame] of frames) {
        mask.source = { ...mask.source, FrameOfReferenceUID: frame };
        if (mask.representationData.Contour)
          mask.representationData.Contour.FrameOfReferenceUID = frame;
      }
      for (const { annotation, id, owner } of ordered) {
        initializeHoles(annotation);
        annotation.annotationUID = id;
        if (options.viewport)
          drawingViewport.set(annotation, new WeakRef(options.viewport));
        annotation.isSelected = isAnnotationSelected(id);
        if (owner) annotation.collectionId = owner.collectionId;
        else delete annotation.collectionId;
        registerAnnotation(
          annotation,
          annotationEntry(annotation.parentAnnotationUID) ?? owner,
          options.readOnly,
          options.visible
        );
      }
    },
    announce(batch: boolean) {
      if (batch) return triggerAnnotationsAdded(annotations);
      for (const { annotation } of prepared) {
        if (enabled) triggerAnnotationAddedForElement(annotation, element);
        else triggerAnnotationAddedForFOR(annotation);
      }
    },
  };
}
