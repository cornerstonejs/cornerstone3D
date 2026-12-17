import { startHoleGesture } from '../../stateManagement/annotation/holeGesture';
import { watchHandle } from '../../stateManagement/annotation/annotationEdit';
import { canEditAnnotation } from '../../display/gesture';
import { state } from '../../store/state';
import { ToolModes } from '../../enums';
import type { EventTypes } from '../../types';

import {
  setAnnotationSelected,
  isAnnotationSelected,
} from '../../stateManagement/annotation/annotationSelection';

// Util
import filterToolsWithMoveableHandles from '../../store/filterToolsWithMoveableHandles';
import filterToolsWithAnnotationsForElement from '../../store/filterToolsWithAnnotationsForElement';
import filterMoveableAnnotationTools from '../../store/filterMoveableAnnotationTools';
import getActiveToolForTouchEvent from '../shared/getActiveToolForTouchEvent';
import getTouchCallbackWithMouseFallback from '../shared/getTouchCallbackWithMouseFallback';
import getToolsWithModesForTouchEvent from '../shared/getToolsWithModesForTouchEvent';

const { Active, Passive } = ToolModes;

/**
 * touchStart - Event handler for touchStart events. Uses `customCallbackHandler` to fire
 * the `touchStartCallback` function on active tools.
 */
export default function touchStart(evt: EventTypes.TouchStartEventType) {
  if (state.isInteractingWithTool) {
    return;
  }
  const activeTool = getActiveToolForTouchEvent(evt);

  // Check for preTouchStartCallbacks (falling back to preMouseDownCallback
  // for tools that declare 'Touch' support without a touch-specific handler).
  // If the tool claims it consumed the event, prevent further checks.
  const preCallback = getTouchCallbackWithMouseFallback(
    activeTool,
    'preTouchStartCallback',
    'preMouseDownCallback'
  );
  if (preCallback) {
    const consumedEvent = preCallback(evt);

    if (consumedEvent) {
      return;
    }
  }

  // Find all tools that might respond to this touch start for annotation interaction.
  // For checking existing annotation interactions (handles, moveable annotations),
  // we need ALL Active and Passive tools regardless of touch binding.
  // This allows editing annotations created by tools bound to different touch gestures.
  // The touch binding only determines which tool creates NEW annotations.
  const allActiveTools = getToolsWithModesForTouchEvent(evt, [Active]);
  const allPassiveTools = getToolsWithModesForTouchEvent(evt, [Passive]);
  const applicableTools = [
    ...(allActiveTools || []),
    ...(allPassiveTools || []),
  ];

  const eventDetail = evt.detail;
  const { element } = eventDetail;

  // Filter tools with annotations for this element
  const annotationToolsWithAnnotations = filterToolsWithAnnotationsForElement(
    element,
    applicableTools
  );

  const canvasCoords = eventDetail.currentPoints.canvas;

  // For the canvas coordinates, find all tools that might respond to this touch start
  // on their handles. This filter will call getHandleNearImagePoint for each tool
  // instance (each annotation)
  const annotationToolsWithMoveableHandles = filterToolsWithMoveableHandles(
    element,
    annotationToolsWithAnnotations,
    canvasCoords,
    'touch'
  );

  const isMultiSelect = false;

  // If there are annotation tools whose handle is near the touch, select the first one
  // that isn't locked. If there's only one annotation tool, select it.
  if (annotationToolsWithMoveableHandles.length > 0) {
    const { tool, annotation, handle } = annotationToolsWithMoveableHandles[0];

    toggleAnnotationSelection(annotation.annotationUID, isMultiSelect);
    if (!canEditAnnotation(element, annotation)) return;
    watchHandle(element, annotation, tool);
    tool.handleSelectedCallback(evt, annotation, handle, 'Touch');

    return;
  }

  // If there were no annotation tools whose handle was near the touch, try to check
  // if any of the annotation tools are interactable (e.g. moving an entire length annotation)
  const moveableAnnotationTools = filterMoveableAnnotationTools(
    element,
    annotationToolsWithAnnotations,
    canvasCoords,
    'touch'
  );

  // If there are annotation tools that are interactable, select the first one
  // that isn't locked. If there's only one annotation tool, select it.
  if (moveableAnnotationTools.length > 0) {
    const { tool, annotation } = moveableAnnotationTools[0];

    toggleAnnotationSelection(annotation.annotationUID, isMultiSelect);
    if (!canEditAnnotation(element, annotation)) return;
    if (startHoleGesture(evt, annotation, true)) return;
    watchHandle(element, annotation, tool);
    tool.toolSelectedCallback(evt, annotation, 'Touch', canvasCoords);

    return;
  }

  // Run the postTouchStartCallback for the active tool if it exists (falling
  // back to postMouseDownCallback for tools that declare 'Touch' support).
  const postCallback = getTouchCallbackWithMouseFallback(
    activeTool,
    'postTouchStartCallback',
    'postMouseDownCallback'
  );
  if (postCallback) {
    const consumedEvent = postCallback(evt);

    if (consumedEvent) {
      // If the tool claims it consumed the event, prevent further checks.
      return;
    }
  }

  // Don't stop propagation so that touchStartActivate can handle the event
}

/**
 * If the annotation is selected, deselect it. If it's not selected, select it
 * @param annotationUID - The AnnotationUID that we
 * want to toggle the selection of.
 * @param isMultiSelect - If true, the annotation. will be deselected if it is
 * already selected, or deselected if it is selected.
 */
function toggleAnnotationSelection(
  annotationUID: string,
  isMultiSelect = false
): void {
  if (isMultiSelect) {
    if (isAnnotationSelected(annotationUID)) {
      setAnnotationSelected(annotationUID, false);
    } else {
      const preserveSelected = true;
      setAnnotationSelected(annotationUID, true, preserveSelected);
    }
  } else {
    const preserveSelected = false;
    setAnnotationSelected(annotationUID, true, preserveSelected);
  }
}
