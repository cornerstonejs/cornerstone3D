import {
  Enums,
  eventTarget,
  getEnabledElement,
  type Types,
} from '@cornerstonejs/core';
import type { Annotation, AnnotationQuery } from '../../types/AnnotationTypes';
import { state } from '../../store/state';
import { assertId } from '../../display/targets';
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

function viewportLocal(toolName: string) {
  const Tool = state?.tools[toolName]?.toolClass as { viewportLocal?: boolean };
  return Tool?.viewportLocal && isToolState(toolName);
}

/** One source of annotations, with a tool index for the rendering loop.
 * The public state functions validate ownership before changing either map. */
const byUID = new Map<string, Annotation>();
const byTool = new Map<string, Set<Annotation>>();

export function getAnnotation(annotationUID: string): Annotation | undefined {
  return byUID.get(annotationUID);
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
  return Array.from(byUID.values());
}

export function storeAnnotation(annotation: Annotation) {
  const {
    annotationUID,
    metadata: { toolName },
  } = annotation;
  if (byUID.has(annotationUID))
    throw new Error('Duplicate annotation UID ' + annotationUID);
  checkAndDefineTextBoxProperty(annotation);
  checkAndDefineCachedStatsProperty(annotation);
  annotation.isLocked = !!annotation.isLocked;
  annotation.isVisible = annotation.isVisible !== false;
  const group = byTool.get(toolName) ?? new Set();
  group.add(annotation);
  byTool.set(toolName, group);
  byUID.set(annotationUID, annotation);
}

export function forgetAnnotation(annotation: Annotation) {
  const {
    annotationUID,
    metadata: { toolName },
  } = annotation;
  if (byUID.get(annotationUID) !== annotation) return;
  byUID.delete(annotationUID);
  const group = byTool.get(toolName);
  group.delete(annotation);
  if (!group.size) byTool.delete(toolName);
}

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

export function queryRecords(query: AnnotationQuery) {
  if (!query || typeof query !== 'object' || Array.isArray(query)) {
    throw new TypeError('Expected an annotation query');
  }
  for (const [key, value] of Object.entries(query)) {
    if (!['toolName', 'collectionId', 'FrameOfReferenceUID'].includes(key))
      throw new Error('Unknown annotation query key ' + key);
    if (value !== undefined) assertId(value);
  }
  const records = query.toolName
    ? (byTool.get(query.toolName) ?? [])
    : byUID.values();
  return Array.from(records).filter((record) => matches(record, query));
}

/** Include image-based findings without a frame only in a pane that has
 * their source. A missing frame never selects every frame in the store. */
export function recordsForElement(toolName: string, element: HTMLDivElement) {
  if (!(element instanceof HTMLDivElement))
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

eventTarget.addEventListener(
  Enums.Events.IMAGE_VOLUME_MODIFIED,
  (event: Types.EventTypes.ImageVolumeModifiedEvent) => {
    const frame = event.detail.FrameOfReferenceUID;
    for (const record of byUID.values()) {
      if (
        record.metadata.FrameOfReferenceUID === frame &&
        record.invalidated !== undefined
      )
        record.invalidated = true;
    }
  }
);
