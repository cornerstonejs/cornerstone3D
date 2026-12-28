import { setToolName } from '../../stateManagement/annotation/annotationShape';
import { annotationEntry } from '../../stateManagement/records';
import type { Annotation, ContourSegmentationAnnotation } from '../../types';

export const FREEHAND = 'PlanarFreehandContourSegmentationTool';

/** Keep the outline as it is stored. The spline and the controls that made it
 * go. Everything else about the contour stays, with the name of its tool. */
export function becomeFreehand(annotation: ContourSegmentationAnnotation) {
  const { metadata, data } = annotation;
  const { polyline } = data.contour;
  metadata.originalToolName ??= metadata.toolName;
  setToolName(annotation, FREEHAND, annotationEntry(annotation.annotationUID));
  delete (data as Annotation['data']).spline;
  data.handles = {
    ...data.handles,
    activeHandleIndex: null,
    points: [polyline[0], polyline[polyline.length - 1]].map((p) => [
      p[0],
      p[1],
      p[2],
    ]),
  };
}
