import {
  cache,
  Enums,
  eventTarget,
  getEnabledElement,
  type Types,
} from '@cornerstonejs/core';
import type { Annotation, AnnotationQuery } from '../../types/AnnotationTypes';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import { state } from '../../store/state';
import {
  allEntries,
  annotationEntry,
  annotationList,
  assertId,
  onAttach,
  onDetach,
  segmentationEntries,
} from '../records';
import {
  hasOnlyReportedResults,
  invalidateForPixels,
  isMeasuredOnVolume,
  measuredOnWorseImage,
} from './resultFreshness';
import {
  checkAndDefineCachedStatsProperty,
  checkAndDefineTextBoxProperty,
} from './utilities/defineProperties';

/** The pane that started this gesture, independent of any other matching views. */
export const drawingViewport = new WeakMap<
  Annotation,
  WeakRef<Types.IViewport>
>();

export function isToolState(name: string) {
  const tool = state?.tools[name]?.toolClass as { annotationKind?: string };
  return tool?.annotationKind === 'toolState';
}

/** The eraser and `removeAllAnnotations` take away findings, and tool state
 * that a user put on a pane, as a magnifying glass. */
export function isErasable(name: string) {
  const tool = state?.tools[name]?.toolClass as { erasable?: boolean };
  return !isToolState(name) || tool?.erasable === true;
}

function viewportLocal(toolName: string) {
  const Tool = state?.tools[toolName]?.toolClass as { viewportLocal?: boolean };
  return Tool?.viewportLocal && isToolState(toolName);
}

/** One source of annotations, with a tool index for the rendering loop.
 * The public state functions validate ownership before changing either map. */
const guides = new Map<string, Annotation>();
const byTool = new Map<string, Set<Annotation>>();

export function getAnnotation(annotationUID: string): Annotation | undefined {
  return (
    (annotationEntry(annotationUID)?.value as Annotation | undefined) ??
    guides.get(annotationUID)
  );
}

/** Mark the annotation and its parents for recalculation after editing a hole. */
export function invalidateAnnotation(annotation: Annotation): void {
  while (annotation) {
    annotation.invalidated = true;
    annotation = annotation.parentAnnotationUID
      ? getAnnotation(annotation.parentAnnotationUID)
      : undefined;
  }
}

export function getAllAnnotations() {
  const items: Annotation[] = [];
  for (const entry of allEntries()) {
    if (entry.target.annotationUID) items.push(entry.value as Annotation);
  }
  return items;
}

export function allRecords() {
  return [...getAllAnnotations(), ...guides.values()];
}

/** Secondary tool index and transient guides only. */
export function indexAnnotation(annotation: Annotation) {
  const {
    annotationUID,
    metadata: { toolName },
  } = annotation;
  if (
    getAnnotation(annotationUID) &&
    getAnnotation(annotationUID) !== annotation
  )
    throw new Error('Duplicate annotation UID ' + annotationUID);
  checkAndDefineTextBoxProperty(annotation);
  checkAndDefineCachedStatsProperty(annotation);
  if (isToolState(toolName)) {
    annotation.isLocked ??= false;
    annotation.isVisible ??= true;
    guides.set(annotationUID, annotation);
  }
  const group = byTool.get(toolName) ?? new Set();
  group.add(annotation);
  byTool.set(toolName, group);
}

export function forgetAnnotation(annotation: Annotation) {
  const {
    annotationUID,
    metadata: { toolName },
  } = annotation;
  if (guides.get(annotationUID) === annotation) guides.delete(annotationUID);
  const group = byTool.get(toolName);
  if (!group) return;
  group.delete(annotation);
  if (!group.size) byTool.delete(toolName);
}

onAttach((entry) => {
  if (entry.target.annotationUID) indexAnnotation(entry.value as Annotation);
});
onDetach((entry) => {
  if (entry.target.annotationUID) forgetAnnotation(entry.value as Annotation);
});

export function matches(annotation: Annotation, query: AnnotationQuery) {
  return (
    (query.toolName === undefined ||
      annotation.metadata?.toolName === query.toolName) &&
    (query.collectionId === undefined ||
      annotation.collectionId === query.collectionId) &&
    (query.FrameOfReferenceUID === undefined ||
      annotation.metadata?.FrameOfReferenceUID === query.FrameOfReferenceUID)
  );
}

/** Tools may keep transient guides outside the findings store. */
export function isGuide(item: Annotation) {
  return guides.get(item.annotationUID) === item;
}

export function queryGuides(query: AnnotationQuery) {
  return Array.from(guides.values()).filter((item) => matches(item, query));
}

// An empty object explicitly selects all records. A DOM element, Map or
// other legacy selector must never look like that empty query in JavaScript.
export function isQueryObject(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

export function queryRecords(query: AnnotationQuery) {
  if (!isQueryObject(query))
    throw new TypeError('Expected an annotation query');
  for (const key of Reflect.ownKeys(query)) {
    if (
      key !== 'toolName' &&
      key !== 'collectionId' &&
      key !== 'FrameOfReferenceUID'
    )
      throw new Error('Unknown annotation query key ' + String(key));
    // Omit an unused filter. An explicitly missing ID could widen a delete.
    assertId(query[key]);
  }
  const records = query.toolName
    ? (byTool.get(query.toolName) ?? [])
    : getAllAnnotations();
  return Array.from(records).filter(
    (record) => !isGuide(record) && matches(record, query)
  );
}

/** Whether an older call passes the element of a pane. Annotations also load
 * where there is no DOM, as in Node. Nothing is an element there. */
export const isPaneElement = (value: unknown): value is HTMLDivElement =>
  typeof HTMLDivElement !== 'undefined' && value instanceof HTMLDivElement;

/** Include image-based findings without a frame only in a pane that has
 * their source. A missing frame never selects every frame in the store. */
export function recordsForElement(toolName: string, element: HTMLDivElement) {
  if (!isPaneElement(element))
    throw new TypeError(
      'Use { toolName, FrameOfReferenceUID } to query a frame'
    );
  const enabled = getEnabledElement(element);
  if (!enabled) throw new Error('Element not enabled');
  const { viewport, FrameOfReferenceUID } = enabled;
  const local = viewportLocal(toolName);
  const toolState = isToolState(toolName);
  const items = Array.from(byTool.get(toolName) ?? []).filter((record) => {
    if (local && drawingViewport.get(record)?.deref() !== viewport)
      return false;
    const { metadata } = record;
    // Scope checks the actual source, including references saved before the
    // synthetic frame ID changed. Tool state belongs to its original frame.
    return (
      metadata.FrameOfReferenceUID === FrameOfReferenceUID ||
      (!toolState &&
        !!(
          metadata.referencedImageId ||
          metadata.volumeId ||
          metadata.displaySetId
        ))
    );
  });
  return { items, viewport };
}

/** Whether the voxels of a volume are the labels of a segmentation. */
function isMaskVolume(volumeId: string): boolean {
  if (
    cache.getVolume(volumeId)?.reductionStatistic ===
    Enums.VoxelStatistics.ForegroundMajority
  )
    return true;
  for (const entry of segmentationEntries()) {
    const mask = (entry.data() as Segmentation)?.representationData?.Labelmap;
    for (const layer of Object.values(mask?.labelmaps ?? {}))
      if ([layer.volumeId, layer.geometryVolumeId].includes(volumeId))
        return true;
  }
  return false;
}

/** More intensities can change a measurement. They cannot change a
 * segmentation boundary or its derived mesh, or what a report says. */
function pixelsChanged(record: Annotation) {
  if (
    record.invalidated !== undefined &&
    !(record.data?.segmentation && record.data.contour) &&
    !hasOnlyReportedResults(record)
  )
    invalidateForPixels(record);
}

eventTarget.addEventListener(
  Enums.Events.IMAGE_VOLUME_MODIFIED,
  (event: Types.EventTypes.ImageVolumeModifiedEvent) => {
    const { FrameOfReferenceUID, volumeId } = event.detail;
    // A stroke changes the volume of a mask, which says nothing about the
    // images under it. Only a tool set up to measure the mask reads its voxels.
    const isMask = !!volumeId && isMaskVolume(volumeId);
    // This comes for each slice that arrives, and to list all annotations takes
    // longer than to go through them. What an observer adds or removes in the
    // meantime counts from the next slice on.
    const currentGuides = [...guides.values()];
    for (const records of [annotationList(), currentGuides]) {
      for (const record of records) {
        if (
          record.metadata.FrameOfReferenceUID === FrameOfReferenceUID &&
          (!isMask || isMeasuredOnVolume(record, volumeId))
        )
          pixelsChanged(record);
      }
    }
  }
);

/**
 * Marks the measurements that a tool made on worse pixels of an image than the
 * ones on display now: a better stage of a progressive load replaced them, or
 * arrived while the viewport showed another image.
 */
export function onImageShown({
  cause,
  image,
}: Types.EventTypes.NewImageEventDetail) {
  // A volume shows no image of its own, see IMAGE_VOLUME_MODIFIED.
  if (!image) return;
  const isOutdated = measuredOnWorseImage(image, cause === 'betterStage');
  allRecords().filter(isOutdated).forEach(pixelsChanged);
}
