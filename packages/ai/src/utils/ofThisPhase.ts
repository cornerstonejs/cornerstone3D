import type { Types } from '@cornerstonejs/core';
import type { Types as ToolTypes } from '@cornerstonejs/tools';

/** A marker selects on the image where it was placed, so it neither shows nor
 * counts at another time point of a 4D series. */
export function ofThisPhase(
  viewport: Types.IViewport,
  markers: ToolTypes.Annotation[]
) {
  const phase = viewport.getViewReference?.()?.dimensionGroupNumber;
  if (phase === undefined) return markers;
  return markers.filter(
    ({ metadata: { dimensionGroupNumber = phase } }) =>
      dimensionGroupNumber === phase
  );
}
