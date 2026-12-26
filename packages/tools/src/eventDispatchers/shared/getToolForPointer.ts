import type { Types } from '@cornerstonejs/core';
import { ToolModes } from '../../enums';
import { getModifierKey } from '../../eventListeners/keyboard/keyDownListener';
import { getToolGroupForViewport } from '../../store/ToolGroupManager';
import getMouseModifier from './getMouseModifier';

/** Use the same binding on pointer down and when a delayed click reaches
 * the tool. A single touch also matches the group's primary mouse button. */
export default function getToolForPointer(
  { viewportId, renderingEngineId }: Types.IViewportId,
  event: MouseEvent | TouchEvent | Record<string, unknown>,
  { buttons, touches }: { buttons?: number; touches?: number }
) {
  const group = getToolGroupForViewport(viewportId, renderingEngineId);
  if (!group) return null;
  const modifierKey = getMouseModifier(event) || getModifierKey();
  const primary = group.getDefaultMousePrimary();
  for (const name of Object.keys(group.toolOptions)) {
    const options = group.toolOptions[name];
    if (options.mode !== ToolModes.Active) continue;
    const bound = options.bindings.some(
      (binding) =>
        binding.modifierKey === modifierKey &&
        (touches == null
          ? binding.mouseButton === (buttons ?? primary)
          : binding.numTouchPoints === touches ||
            (touches === 1 && binding.mouseButton === primary))
    );
    if (bound) return group.getToolInstance(name);
  }
}
