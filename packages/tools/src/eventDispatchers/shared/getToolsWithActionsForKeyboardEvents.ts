import type { ToolModes } from '../../enums';
import { getToolGroupForViewport } from '../../store/ToolGroupManager';
import getMouseModifier from './getMouseModifier';
import type { EventTypes, ToolAction } from '../../types';

/** A plain binding never handles a modified shortcut. */
export default function getToolsWithModesForKeyboardEvent(
  evt: EventTypes.KeyDownEventType,
  toolModes: ToolModes[]
) {
  const toolsWithActions = new Map();
  const { renderingEngineId, viewportId } = evt.detail;
  const toolGroup = getToolGroupForViewport(viewportId, renderingEngineId);

  if (!toolGroup) {
    return toolsWithActions;
  }

  const toolGroupToolNames = Object.keys(toolGroup.toolOptions);
  const { key, ctrlKey, shiftKey, altKey, metaKey, repeat } = evt.detail;
  if ([ctrlKey, shiftKey, altKey, metaKey].filter(Boolean).length > 2)
    return toolsWithActions;
  const modifierKey = getMouseModifier(evt.detail);

  for (let j = 0; j < toolGroupToolNames.length; j++) {
    const toolName = toolGroupToolNames[j];
    const tool = toolGroup.getToolInstance(toolName);
    const actionsConfig = tool.configuration?.actions;
    if (!actionsConfig) {
      continue;
    }
    const actions = Object.values<ToolAction>(actionsConfig);

    if (!actions?.length || !toolModes.includes(tool.mode)) {
      continue;
    }

    const action = actions.find(
      (action) =>
        (!repeat || action.repeat) &&
        action.bindings?.some(
          (binding) =>
            binding.key?.toLowerCase() === key.toLowerCase() &&
            binding.modifierKey === modifierKey
        )
    );

    if (action) {
      toolsWithActions.set(tool, action);
    }
  }

  return toolsWithActions;
}
