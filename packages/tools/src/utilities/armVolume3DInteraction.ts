import { getEnabledElement, utilities } from '@cornerstonejs/core';
import { Events } from '../enums';

const { beginVolume3DInteraction, endVolume3DInteraction } = utilities;

/**
 * Arms Volume3D interactive quality for the element, and restores full
 * quality on mouseup / touchend / touchcancel.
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
    if (endVolume3DInteraction(viewport) && !viewport.isDestroyed) {
      viewport.render();
    }
  };

  // Double-click detection can deliver MOUSE_DOWN after native mouseup.
  // The matching tool event still ends that interaction on this element.
  element.addEventListener(Events.MOUSE_UP, cleanup, { once: true });
  element.addEventListener(Events.MOUSE_CLICK, cleanup, { once: true });
  document.addEventListener('mouseup', cleanup, { once: true });
  document.addEventListener('touchend', cleanup, { once: true });
  document.addEventListener('touchcancel', cleanup, { once: true });
  return true;
}
