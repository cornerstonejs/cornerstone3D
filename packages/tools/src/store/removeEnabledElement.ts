import { viewportKey } from './viewportKey';
import areIdsOfAnotherElement from './areIdsOfAnotherElement';
import { finishInput } from '../eventListeners/interactionHistory';
import { releaseDisplay } from '../display';
import { stopClip } from '../utilities/cine/playClip';
import type { Types } from '@cornerstonejs/core';
import {
  mouseEventListeners,
  wheelEventListener,
  touchEventListeners,
  keyEventListener,
  imageChangeEventListener,
} from '../eventListeners';
import {
  imageRenderedEventDispatcher,
  cameraModifiedEventDispatcher,
  newImageEventDispatcher,
  mouseToolEventDispatcher,
  keyboardToolEventDispatcher,
  imageSpacingCalibratedEventDispatcher,
  touchToolEventDispatcher,
  cameraResetEventDispatcher,
} from '../eventDispatchers';
// ~~

import filterToolsWithAnnotationsForElement from './filterToolsWithAnnotationsForElement';
import { state } from './state';
import getToolsWithModesForElement from '../utilities/getToolsWithModesForElement';
import { ToolModes } from '../enums';
import { removeAnnotation } from '../stateManagement';
import getSynchronizersForViewport from './SynchronizerManager/getSynchronizersForViewport';
import getToolGroupForViewport from './ToolGroupManager/getToolGroupForViewport';
import { annotationRenderingEngine } from '../stateManagement/annotation/AnnotationRenderingEngine';
import { removeSurfaceSlicePropsOfDisabledViewport } from '../tools/displayTools/Surface/surfaceSliceProps';
import { removeContourCutsOfViewport } from '../tools/displayTools/Contour/contourCuts';
import {
  stackPrefetch,
  stackContextPrefetch,
} from '../utilities/stackPrefetch';

const VIEWPORT_ELEMENT = 'viewport-element';

function removeEnabledElement(
  elementDisabledEvt: Types.EventTypes.ElementDisabledEvent
): void {
  // Is DOM element
  const { element, viewport, viewportId, renderingEngineId } =
    elementDisabledEvt.detail;
  const ids = { renderingEngineId, viewportId };
  const ownsIds = !areIdsOfAnotherElement({ element, ...ids });

  stopClip(element, { stopDynamicCine: false });
  finishInput(element);
  releaseDisplay(viewport, true);
  if (ownsIds) {
    delete state.svgNodeCache[viewportKey(ids)];
  }
  _removeSvgNode(element);

  // Remove this element from the annotation rendering engine
  annotationRenderingEngine.removeViewportElement(viewportId, element);

  // Listeners
  mouseEventListeners.disable(element);
  wheelEventListener.disable(element);
  touchEventListeners.disable(element);
  keyEventListener.disable(element);

  // labelmap
  imageChangeEventListener.disable(element);

  // Dispatchers: renderer
  imageRenderedEventDispatcher.disable(element);
  cameraModifiedEventDispatcher.disable(element);
  newImageEventDispatcher.disable(element);
  imageSpacingCalibratedEventDispatcher.disable(element);
  cameraResetEventDispatcher.disable(element);

  // Dispatchers: interaction
  mouseToolEventDispatcher.disable(element);
  keyboardToolEventDispatcher.disable(element);
  touchToolEventDispatcher.disable(element);

  // State
  // @TODO: We used to "disable" the tool before removal. Should we preserve the hook that would call on tools?
  if (ownsIds) {
    _removeViewportFromSynchronizers(ids);
    _removeViewportFromToolGroup(ids);
  }
  if (viewport) {
    removeSurfaceSlicePropsOfDisabledViewport(viewport);
    removeContourCutsOfViewport(viewport);
  }
  _disableStackPrefetch(element);

  // _removeAllToolsForElement(canvas)
  _removeEnabledElement(element);
}

const _removeViewportFromSynchronizers = (ids: Types.IViewportId) => {
  const synchronizers = getSynchronizersForViewport(
    ids.viewportId,
    ids.renderingEngineId
  );
  synchronizers.forEach((sync) => {
    sync.remove(ids);
  });
};

const _removeViewportFromToolGroup = ({
  renderingEngineId,
  viewportId,
}: Types.IViewportId) => {
  const toolGroup = getToolGroupForViewport(viewportId, renderingEngineId);

  if (toolGroup) {
    toolGroup.removeViewports(renderingEngineId, viewportId);
  }
};

/**
 * Stops both stack prefetches of the element, which takes their listeners,
 * timers, state and queued requests away. It runs while the element is still
 * enabled, as the state of a prefetch is kept by the id of its viewport.
 */
const _disableStackPrefetch = (element: HTMLDivElement) => {
  stackPrefetch.disable(element);
  stackContextPrefetch.disable(element);
};

const _removeAllToolsForElement = function (element) {
  const tools = getToolsWithModesForElement(element, [
    ToolModes.Active,
    ToolModes.Passive,
  ]);

  const toolsWithData = filterToolsWithAnnotationsForElement(element, tools);
  toolsWithData.forEach(({ annotations }) => {
    annotations.forEach((annotation) => {
      removeAnnotation(annotation.annotationUID);
    });
  });
};

function _removeSvgNode(element: HTMLDivElement) {
  const internalViewportNode = element.querySelector(`div.${VIEWPORT_ELEMENT}`);
  // A slide viewer in the same layer can hold an svg of its own.
  const svgLayer = internalViewportNode.querySelector(':scope > .svg-layer');
  if (svgLayer) {
    internalViewportNode.removeChild(svgLayer);
  }
}

/**
 * @private
 * @param enabledElement
 */
const _removeEnabledElement = function (element: HTMLDivElement) {
  const foundElementIndex = state.enabledElements.findIndex(
    (el) => el === element
  );

  if (foundElementIndex > -1) {
    state.enabledElements.splice(foundElementIndex, 1);
  }
};

export default removeEnabledElement;
