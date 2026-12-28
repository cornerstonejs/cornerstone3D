import type { Types } from '@cornerstonejs/core';
import type { ContourSegmentationAnnotation as Contour } from '../../types';
import { atContourSource, scopeContext } from '../../display/scope';
import { released } from '../../display/lifetime';
import { annotationEntry, guard } from '../../stateManagement/records';
import { sameSliceAs } from './contourPlanes';

/** Polygon operations consume the source as well as the targets. Check
 * every ring and its holes before changing any of them. The supplied
 * viewport defines the coordinate transform, even if a ring is hidden. */
export function editableContours(
  viewport: Types.IViewport,
  source: Contour,
  targets: Contour[]
) {
  if (!viewport || released(viewport) || !targets.length) return false;
  const context = scopeContext(viewport);
  if (targets.includes(source)) return false;
  const onSlice = sameSliceAs(source);
  return [source, ...targets].every((item) => {
    const entry = annotationEntry(item.annotationUID);
    return (
      entry?.data() === item &&
      item.data.segmentation &&
      atContourSource(context, item, source) &&
      onSlice(item) &&
      guard(entry, true)
    );
  });
}
