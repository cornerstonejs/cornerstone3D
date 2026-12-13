import { getEnabledElement } from '@cornerstonejs/core';
import { display } from '../../display';
import { inputHeld } from '../../eventListeners/interactionHistory';
import getActiveToolForKeyboardEvent from '../shared/getActiveToolForKeyboardEvent';
import getToolsWithActionsForKeyboardEvent from '../shared/getToolsWithActionsForKeyboardEvents';
import type { KeyDownEventType } from '../../types/EventTypes';
import ToolModes from '../../enums/ToolModes';
import { getToolGroupForViewport } from '../../store/ToolGroupManager';

/**
 * KeyDown event listener to handle viewport cursor icon changes
 *
 * @param evt - The KeyboardEvent
 */
export default function keyDown(evt: KeyDownEventType): void {
  if (inputHeld() || evt.defaultPrevented) return;
  // get the active tool given the key and mouse button
  const activeTool = getActiveToolForKeyboardEvent(evt);

  if (activeTool) {
    const { renderingEngineId, viewportId } = evt.detail;

    const toolGroup = getToolGroupForViewport(viewportId, renderingEngineId);

    const toolName = activeTool.getToolName();
    if (Object.keys(toolGroup.toolOptions).includes(toolName)) {
      toolGroup.setViewportsCursorByToolName(toolName);
    }
  }

  const activeToolsWithEventBinding = getToolsWithActionsForKeyboardEvent(evt, [
    ToolModes.Active,
  ]);

  if (activeToolsWithEventBinding?.size) {
    evt.preventDefault();
    const { element } = evt.detail;
    for (const [key, value] of [...activeToolsWithEventBinding.entries()]) {
      // Calls the method that implements the action, which can be a string
      // in which case it belongs to the tool instance, or a function
      // Call it on the tool instance, with the element and configuration value
      // so that the method can depend on the specific configuration in use.
      const method =
        typeof value.method === 'function' ? value.method : key[value.method];
      method.call(key, element, value, evt);
    }
    return;
  }

  // These are viewport actions. A tool switch must not strand a draft,
  // and several active tools must not handle the same press independently.
  const { key, element, ctrlKey, altKey, shiftKey, metaKey, repeat } =
    evt.detail;
  if (
    repeat ||
    ctrlKey ||
    altKey ||
    shiftKey ||
    metaKey ||
    !['Escape', 'Enter'].includes(key)
  )
    return;
  const viewport = getEnabledElement(element)?.viewport;
  if (!viewport) return;
  const view = display.forViewport(viewport);
  if (key === 'Escape') {
    if (view.cancel()) evt.preventDefault();
  } else if (view.preview.pending) {
    evt.preventDefault();
    view.preview.accept();
  }
}
