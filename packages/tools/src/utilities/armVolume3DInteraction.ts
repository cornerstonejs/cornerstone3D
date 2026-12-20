import { getEnabledElement, utilities } from '@cornerstonejs/core';
import { Events } from '../enums';

const { beginVolume3DInteraction, endVolume3DInteraction } = utilities;

/**
 * Arms legacy Volume3D interactive quality for the element, and restores full
 * quality on mouseup / touchend / touchcancel.
 *
 * The double-click detection can send MOUSE_DOWN after the native mouseup of a
 * quick click, so the tools events MOUSE_UP and MOUSE_CLICK also end the
 * interaction.
 *
 * With Target FPS on (the default), the viewport steers the quality and
 * `sampleDistanceFactor` is ignored. With Target FPS off, `sampleDistanceFactor`
 * is applied when it is a finite number > 0; otherwise the default ×2 is used.
 *
 * Returns true when interaction quality was armed.
 */
export default function armVolume3DInteraction(
  element: HTMLDivElement,
  options?: { sampleDistanceFactor?: number }
): boolean {
  const viewport = getEnabledElement(element)?.viewport;
  if (!viewport || !beginVolume3DInteraction(viewport, options)) {
    return false;
  }

  const cleanup = () => {
    document.removeEventListener('mouseup', cleanup);
    document.removeEventListener('touchend', cleanup);
    document.removeEventListener('touchcancel', cleanup);
    element.removeEventListener(Events.MOUSE_UP, cleanup);
    element.removeEventListener(Events.MOUSE_CLICK, cleanup);
    if (endVolume3DInteraction(viewport)) {
      viewport.render();
    }
  };

  document.addEventListener('mouseup', cleanup, { once: true });
  document.addEventListener('touchend', cleanup, { once: true });
  document.addEventListener('touchcancel', cleanup, { once: true });
  element.addEventListener(Events.MOUSE_UP, cleanup);
  element.addEventListener(Events.MOUSE_CLICK, cleanup);
  return true;
}
