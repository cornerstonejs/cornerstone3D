import { utilities } from '@cornerstonejs/core';
import {
  captureShape,
  shapePart,
} from '../../stateManagement/annotation/annotationShape';
import { reportModified } from '../../stateManagement/annotation/helpers/state';
import { performEdit } from '../../stateManagement/editHistory';
import { annotationEntry, guard } from '../../stateManagement/records';
import { triggerSegmentationDataModified } from '../../stateManagement/segmentation/triggerSegmentationEvents';
import type { ContourSegmentationAnnotation as Contour } from '../../types';
import { finishInterpolation } from '../contours/interpolation/interpolationQueue';
import { FREEHAND, becomeFreehand } from './freehandContour';

/** Change the tool used to edit a contour. Keep its identity, family,
 * placement and presentation. Reindex it under its new tool. Undo gives the
 * controls of the former tool back. */
export default function convertContourSegmentationAnnotation(
  annotation: Contour
): Contour | undefined {
  finishInterpolation();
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
  const shape = shapePart([captureShape(entry)], {
    apply() {
      becomeFreehand(annotation);
      annotation.data.cachedStats = {};
      annotation.invalidated = true;
    },
  });
  performEdit({
    id: utilities.uuidv4(),
    operationType: 'annotation',
    affected: [entry],
    parts: [
      {
        ...shape,
        announce(undo, first) {
          // The outline is the same, so interpolation has nothing to follow.
          if (first)
            reportModified(annotation, undefined, undefined, 'settled');
          else shape.announce(undo);
          const { segmentation } = annotation.data;
          if (segmentation)
            triggerSegmentationDataModified(
              segmentation.segmentationId,
              undefined,
              segmentation.segmentIndex
            );
        },
      },
    ],
  });
  return annotation;
}
