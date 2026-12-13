import { mountedViews } from '../../display/mounted';
import { segmentationEntry } from '../../display/targets';
import { scopeContext } from '../../display/scope';
import { describe } from '../../display/evaluation';

/** Resolve current settings, including changes made before the next frame.
 * A worker started immediately after showing or hiding a mask must see them. */
export function getViewportsWithSegmentation(segmentationId: string) {
  const entry = segmentationEntry(segmentationId);
  if (!entry) return [];
  return Array.from(mountedViews()).filter(
    (viewport) =>
      !viewport.isDestroyed &&
      viewport.getCurrentMode?.() !== 'empty' &&
      describe(scopeContext(viewport), entry).visible
  );
}
