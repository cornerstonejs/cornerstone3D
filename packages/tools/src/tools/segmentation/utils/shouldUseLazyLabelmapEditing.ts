import { getConfig } from '../../../config';

/**
 * An overwrite policy plans the whole stroke before it mutates any layer.
 * Other strokes advance once per pointer event on all renderers. In
 * particular a dynamic threshold must grow in the same order on Canvas.
 */
export function shouldUseLazyLabelmapEditing(): boolean {
  return getConfig().segmentation?.overwriteMode !== undefined;
}
