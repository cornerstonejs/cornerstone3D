import { allRecords } from './stateManagement/annotation/annotationIndex';
import { removeRecords } from './stateManagement/annotation/removeRecords';
import { initializeDisplay } from './display/settings';
import { resetDisplay } from './display';
import { eventTarget, Enums } from '@cornerstonejs/core';
import { Events as TOOLS_EVENTS } from './enums';
import { addEnabledElement, removeEnabledElement } from './store';
import { resetCornerstoneToolsState } from './store/state';
import {
  annotationCompletedListener,
  annotationSelectionListener,
  annotationModifiedListener,
  segmentationDataModifiedEventListener,
  segmentationModifiedListener,
} from './eventListeners';
import { annotationInterpolationEventDispatcher } from './eventDispatchers';

import * as ToolGroupManager from './store/ToolGroupManager';
import { defaultSegmentationStateManager } from './stateManagement/segmentation/SegmentationStateManager';
import { setConfig } from './config';
import type { Config } from './config';
import segmentationRemovedListener from './eventListeners/segmentation/segmentationRemovedEventListener';
import renderingPipelineChangedListener from './eventListeners/segmentation/renderingPipelineChangedListener';
import dynamicVolumeDimensionGroupChangedListener from './eventListeners/segmentation/dynamicVolumeDimensionGroupChangedListener';
import { registerBuiltInSegmentationRepresentationDisplays } from './tools/displayTools/registerBuiltInSegmentationRepresentationDisplays';

import { installInteractionHistory } from './eventListeners/interactionHistory';
import { takeViewerGestures } from '@cornerstonejs/core/utilities/viewerGestureBridge';
import takesViewerGesture from './eventDispatchers/shared/takesViewerGesture';
import { retainMaskImages } from './stateManagement/segmentation/labelmapModel/maskImageLifetime';
let stopInteractionHistory: (() => void) | undefined;
let stopRetainingMaskImages: (() => void) | undefined;
let stopTakingViewerGestures: (() => void) | undefined;
let csToolsInitialized = false;

/**
 * Initialize the cornerstoneTools package. It will add event listeners for mouse
 * and keyboard events.
 * @param defaultConfiguration - A configuration object that will be used to
 * initialize the tool.
 */
export function init(defaultConfiguration = {} as Config): void {
  if (csToolsInitialized) {
    return;
  }

  initializeDisplay(defaultConfiguration.display);
  registerBuiltInSegmentationRepresentationDisplays();
  setConfig(defaultConfiguration);

  _addCornerstoneEventListeners();
  _addCornerstoneToolsEventListeners();

  stopInteractionHistory = installInteractionHistory();
  stopRetainingMaskImages = retainMaskImages();
  stopTakingViewerGestures = takeViewerGestures(takesViewerGesture);
  csToolsInitialized = true;
}

/**
 * It destroys and cleanup state for cornerstone3DTools. It removes all the tools
 * that were added to the tool groups and restore states. It also removes all
 * event listeners.
 */
export function destroy(): void {
  stopInteractionHistory?.();
  stopInteractionHistory = undefined;
  stopTakingViewerGestures?.();
  stopTakingViewerGestures = undefined;
  _removeCornerstoneEventListeners();
  _removeCornerstoneToolsEventListeners();

  // Important: destroy ToolGroups first, in order for cleanup to work correctly for the
  // added tools.
  ToolGroupManager.destroy();

  // Remove all tools
  resetCornerstoneToolsState();

  // remove all annotation.
  removeRecords(allRecords());
  const segmentationStateManager = defaultSegmentationStateManager;
  segmentationStateManager.resetState();
  stopRetainingMaskImages?.();
  stopRetainingMaskImages = undefined;
  resetDisplay();
  csToolsInitialized = false;
}

/**
 * Wires up event listeners for the Cornerstone#ElementDisabled and
 * Cornerstone#ElementEnabled events.
 *
 * @internal
 */
function _addCornerstoneEventListeners(): void {
  // Clear any listeners that may already be set
  _removeCornerstoneEventListeners();

  const elementEnabledEvent = Enums.Events.ELEMENT_ENABLED;
  const elementDisabledEvent = Enums.Events.ELEMENT_DISABLED;

  eventTarget.addEventListener(elementEnabledEvent, addEnabledElement);
  eventTarget.addEventListener(elementDisabledEvent, removeEnabledElement);
  // A live render-backend switch rebuilds viewport render paths in place;
  // segmentation representations must re-reconcile against the new actors.
  eventTarget.addEventListener(
    Enums.Events.RENDERING_PIPELINE_CHANGED,
    renderingPipelineChangedListener
  );
  eventTarget.addEventListener(
    Enums.Events.DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED,
    dynamicVolumeDimensionGroupChangedListener
  );
  annotationInterpolationEventDispatcher.enable();
}

/**
 * Removes event listeners for the Cornerstone#ElementDisabled and
 * Cornerstone#ElementEnabled events.
 *
 */
function _removeCornerstoneEventListeners(): void {
  const elementEnabledEvent = Enums.Events.ELEMENT_ENABLED;
  const elementDisabledEvent = Enums.Events.ELEMENT_DISABLED;

  eventTarget.removeEventListener(elementEnabledEvent, addEnabledElement);
  eventTarget.removeEventListener(elementDisabledEvent, removeEnabledElement);
  eventTarget.removeEventListener(
    Enums.Events.RENDERING_PIPELINE_CHANGED,
    renderingPipelineChangedListener
  );
  eventTarget.removeEventListener(
    Enums.Events.DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED,
    dynamicVolumeDimensionGroupChangedListener
  );
  annotationInterpolationEventDispatcher.disable();
}

/**
 * It adds an event listener to the event target (the cornerstoneTools object) for
 * the annotation selected and annotation modified events.
 */
function _addCornerstoneToolsEventListeners() {
  // Clear any listeners that may already be set
  _removeCornerstoneToolsEventListeners();

  /**
   * Annotation
   */
  eventTarget.addEventListener(
    TOOLS_EVENTS.ANNOTATION_COMPLETED,
    annotationCompletedListener
  );

  eventTarget.addEventListener(
    TOOLS_EVENTS.ANNOTATION_MODIFIED,
    annotationModifiedListener
  );

  eventTarget.addEventListener(
    TOOLS_EVENTS.ANNOTATION_SELECTION_CHANGE,
    annotationSelectionListener
  );

  eventTarget.addEventListener(
    TOOLS_EVENTS.ANNOTATION_SELECTION_CHANGE,
    annotationSelectionListener
  );

  /**
   * Segmentation
   */
  eventTarget.addEventListener(
    TOOLS_EVENTS.SEGMENTATION_MODIFIED,
    segmentationModifiedListener
  );

  eventTarget.addEventListener(
    TOOLS_EVENTS.SEGMENTATION_DATA_MODIFIED,
    segmentationDataModifiedEventListener
  );

  eventTarget.addEventListener(
    TOOLS_EVENTS.SEGMENTATION_REMOVED,
    segmentationRemovedListener
  );
}

/**
 * Remove the event listener for the the annotation selected and annotation modified events.
 */
function _removeCornerstoneToolsEventListeners() {
  /**
   * Annotation
   */
  eventTarget.removeEventListener(
    TOOLS_EVENTS.ANNOTATION_COMPLETED,
    annotationCompletedListener
  );

  eventTarget.removeEventListener(
    TOOLS_EVENTS.ANNOTATION_MODIFIED,
    annotationModifiedListener
  );

  eventTarget.removeEventListener(
    TOOLS_EVENTS.ANNOTATION_SELECTION_CHANGE,
    annotationSelectionListener
  );

  eventTarget.removeEventListener(
    TOOLS_EVENTS.ANNOTATION_SELECTION_CHANGE,
    annotationSelectionListener
  );

  /**
   * Segmentation
   */

  eventTarget.removeEventListener(
    TOOLS_EVENTS.SEGMENTATION_MODIFIED,
    segmentationModifiedListener
  );

  eventTarget.removeEventListener(
    TOOLS_EVENTS.SEGMENTATION_DATA_MODIFIED,
    segmentationDataModifiedEventListener
  );

  eventTarget.removeEventListener(
    TOOLS_EVENTS.SEGMENTATION_REMOVED,
    segmentationRemovedListener
  );
}

export default init;
