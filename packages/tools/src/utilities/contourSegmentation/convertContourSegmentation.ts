import type { ContourSegmentationAnnotation as Contour } from '../../types';
import { annotationEntry, guard } from '../../stateManagement/records';
import {
  forgetAnnotation,
  indexAnnotation,
} from '../../stateManagement/annotation/annotationIndex';
import { triggerAnnotationModified } from '../../stateManagement/annotation/helpers/state';

const FREEHAND = 'PlanarFreehandContourSegmentationTool';

/** Change the tool used to edit a contour. Keep its identity, family,
 * placement and presentation. Reindex it under its new tool. */
export default function convertContourSegmentationAnnotation(
  annotation: Contour
): Contour | undefined {
  const entry = annotationEntry(annotation.annotationUID);
  const polyline = annotation.data?.contour?.polyline;
  if (
    entry?.data() !== annotation ||
    !polyline ||
    polyline.length < 3 ||
    !guard(entry, true)
  )
    return;
  if (annotation.metadata.toolName === FREEHAND) return annotation;
  forgetAnnotation(annotation);
  const { metadata, data } = annotation;
  metadata.originalToolName ??= metadata.toolName;
  metadata.toolName = FREEHAND;
  data.handles = {
    ...data.handles,
    points: [polyline[0], polyline[polyline.length - 1]].map((p) => [
      p[0],
      p[1],
      p[2],
    ]),
  };
  data.cachedStats = {};
  annotation.invalidated = true;
  indexAnnotation(annotation);
  triggerAnnotationModified(annotation);
  return annotation;
}
