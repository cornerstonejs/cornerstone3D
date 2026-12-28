import { inputHeld } from '../../eventListeners/interactionHistory';
import getActiveToolForKeyboardEvent from '../shared/getActiveToolForKeyboardEvent';
import type { KeyDownEventType } from '../../types/EventTypes';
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
}
