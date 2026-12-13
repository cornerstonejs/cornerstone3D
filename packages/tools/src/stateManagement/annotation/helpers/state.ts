import {
  getEnabledElement,
  triggerEvent,
  eventTarget,
} from '@cornerstonejs/core';
import { drawingViewport } from '../annotationIndex';
import { annotationEntry } from '../../../display/targets';
import { Events, ChangeTypes } from '../../../enums';
import type { Annotation } from '../../../types/AnnotationTypes';
import type {
  AnnotationAddedEventDetail,
  AnnotationModifiedEventDetail,
  AnnotationCompletedEventDetail,
  ContourAnnotationCompletedEventDetail,
  AnnotationRemovedEventDetail,
} from '../../../types/EventTypes';

/**
 * It triggers an event for the element when an annotation is added
 * @param annotation - Annotation - The annotation that was added.
 * @param element - The element that the annotation was added to.
 */
function triggerAnnotationAddedForElement(
  annotation: Annotation,
  element: HTMLDivElement
) {
  const enabledElement = getEnabledElement(element);
  const { renderingEngine, viewportId } = enabledElement;

  const eventType = Events.ANNOTATION_ADDED;

  const eventDetail: AnnotationAddedEventDetail = {
    annotation,
    viewportId,
    renderingEngineId: renderingEngine.id,
  };

  triggerEvent(eventTarget, eventType, eventDetail);
}

/** A data import is one event, regardless of how many panes show the series. */
function triggerAnnotationAddedForFOR(annotation: Annotation) {
  triggerEvent(eventTarget, Events.ANNOTATION_ADDED, { annotation });
}

export function triggerAnnotationsAdded(annotations: Annotation[]) {
  if (!annotations.length) return;
  const collectionIds = [
    ...new Set(annotations.map((a) => a.collectionId).filter(Boolean)),
  ];
  triggerEvent(eventTarget, Events.ANNOTATIONS_ADDED, {
    annotations,
    collectionIds,
  });
}

/**
 * Triggers an annotation removed event.
 * @param eventDetail - Event detail
 */
function triggerAnnotationRemoved(
  eventDetail: AnnotationRemovedEventDetail
): void {
  const eventType = Events.ANNOTATION_REMOVED;
  triggerEvent(eventTarget, eventType, eventDetail);
}

/**
 * Triggers an annotation modified event.
 * Note this no longer requires the element, which should be handled by testing
 * to see which viewports this element is shown on.
 */
function triggerAnnotationModified(
  annotation: Annotation,
  element?: HTMLDivElement,
  changeType = ChangeTypes.HandlesUpdated
): void {
  const entry = annotationEntry(annotation.annotationUID);
  if (entry && entry.data() === annotation) entry.revision++;
  const enabledElement = element && getEnabledElement(element);
  const { viewportId, renderingEngineId } = enabledElement || {};
  const eventType = Events.ANNOTATION_MODIFIED;
  const eventDetail: AnnotationModifiedEventDetail = {
    annotation,
    viewportId,
    renderingEngineId,
    changeType,
  };

  triggerEvent(eventTarget, eventType, eventDetail);
}

/**
 * Triggers an annotation completed event.
 */
function triggerAnnotationCompleted(annotation: Annotation): void {
  const eventDetail: AnnotationCompletedEventDetail = {
    annotation,
  };

  _triggerAnnotationCompleted(eventDetail);
}

/**
 * Triggers an annotation completed event for contours (same annotation completed
 * event but with more specific details).
 */
function triggerContourAnnotationCompleted(
  annotation: Annotation,
  contourHoleProcessingEnabled = false
): void {
  const eventDetail: ContourAnnotationCompletedEventDetail = {
    annotation,
    contourHoleProcessingEnabled,
  };

  _triggerAnnotationCompleted(eventDetail);
}

/**
 * Triggers an annotation completed event for the `detail` provided
 * @param eventDetail - Event detail
 */
function _triggerAnnotationCompleted(
  eventDetail: AnnotationCompletedEventDetail
) {
  const viewport = drawingViewport.get(eventDetail.annotation)?.deref();
  if (viewport) {
    eventDetail.viewportId = viewport.id;
    eventDetail.renderingEngineId = viewport.renderingEngineId;
  }
  const eventType = Events.ANNOTATION_COMPLETED;
  triggerEvent(eventTarget, eventType, eventDetail);
}

export {
  triggerAnnotationAddedForElement,
  triggerAnnotationAddedForFOR,
  triggerAnnotationRemoved,
  triggerAnnotationModified,
  triggerAnnotationCompleted,
  triggerContourAnnotationCompleted,
};
