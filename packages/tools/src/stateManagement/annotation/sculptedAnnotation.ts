import type { Types } from '@cornerstonejs/core';
import type { Annotation } from '../../types';

/** The contour that a sculptor pushes, from the first drag to the end of the
 * gesture, and the pane of that drag. There is one gesture at a time. */
let sculpted: { annotation: Annotation; viewport: Types.IViewport } | undefined;

export function beginSculpting(
  annotation: Annotation,
  viewport: Types.IViewport
) {
  sculpted = { annotation, viewport };
}

export function endSculpting() {
  sculpted = undefined;
}

/** The text box of this contour would follow the outline into the area that
 * the user looks at. A pane that closes takes its gesture along. */
export function isBeingSculpted(annotation: Annotation) {
  return sculpted?.annotation === annotation && !sculpted.viewport.isDestroyed;
}
