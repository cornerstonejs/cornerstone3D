import type { Types } from '@cornerstonejs/core';
import type { InterpolationROIAnnotation } from '../../../types/ToolSpecificAnnotationTypes';
import { atContourSource, scopeContext } from '../../../display/scope';
import { getEntry, type Entry } from '../../../stateManagement/records';

/** Include every slice and both generated and manual contours. A reader can
 * hide a contour without changing the interpolation it belongs to. */
export function interpolationContours(
  viewport: Types.IViewport,
  origin: InterpolationROIAnnotation
) {
  const result: InterpolationROIAnnotation[] = [];
  const segment = origin.data.segmentation;
  if (!segment) return result;
  const context = scopeContext(viewport);
  const toolName = origin.metadata.originalToolName ?? origin.metadata.toolName;
  function visit(entry: Entry) {
    const annotation = entry.data() as InterpolationROIAnnotation;
    if (!annotation?.data?.segmentation) return;
    const { metadata } = annotation;
    if (
      (metadata.originalToolName ?? metadata.toolName) === toolName &&
      atContourSource(context, annotation, origin)
    ) {
      result.push(annotation);
    }
    for (const child of entry.children) visit(child);
  }
  for (const entry of getEntry({
    segmentationId: segment.segmentationId,
    segmentIndex: segment.segmentIndex,
  })?.children ?? [])
    visit(entry);
  return result;
}
