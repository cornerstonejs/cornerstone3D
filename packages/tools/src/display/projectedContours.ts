import type { Types } from '@cornerstonejs/core';
import type { Annotation } from '../types/AnnotationTypes';

// A cross-section exists only for the displayed slice. The same geometry may
// be shared by several panes, each of which releases its own reference.
const projections = new WeakMap<Types.IViewport, Map<string, Annotation[]>>();

export function setProjectedContours(
  viewport: Types.IViewport,
  segmentationId: string,
  annotations?: Annotation[]
) {
  if (!annotations) {
    projections.get(viewport)?.delete(segmentationId);
    return;
  }
  const byMask = projections.get(viewport) ?? new Map();
  byMask.set(segmentationId, annotations);
  projections.set(viewport, byMask);
}

export function projectedContours(viewport: Types.IViewport, toolName: string) {
  const contours: Annotation[] = [];
  projections.get(viewport)?.forEach((items) => {
    for (const item of items) {
      if (item.metadata.toolName === toolName) contours.push(item);
    }
  });
  return contours;
}
