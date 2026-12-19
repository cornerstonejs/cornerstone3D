import { utilities as csUtils } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { getBoundingBoxAroundShapeIJK } from '../boundingBox/getBoundingBoxAroundShape';
import extend2DBoundingBoxInViewAxis from '../boundingBox/extend2DBoundingBoxInViewAxis';

type Options = {
  numSlicesToProject?: number;
};

function getBoundsIJKFromRectangleAnnotations(
  annotations,
  referenceVolume,
  options = {} as Options
) {
  const boxes: Types.BoundsIJK[] = [];
  annotations.forEach((annotation) => {
    const { data } = annotation;
    const { points } = data.handles;

    const { imageData, dimensions } = referenceVolume;

    let pointsToUse = points;
    // If the tool is a 2D tool but has projection points, use them
    if (data.cachedStats?.projectionPoints?.length) {
      const { projectionPoints } = data.cachedStats;
      pointsToUse = projectionPoints.flat();
    }

    const rectangleCornersIJK = pointsToUse.map(
      (world) => csUtils.transformWorldToIndex(imageData, world) as Types.Point3
    );
    let boundsIJK = getBoundingBoxAroundShapeIJK(
      rectangleCornersIJK,
      dimensions
    );

    // If the tool is 2D but it is configured to project to X amount of slices
    // Don't project the slices if projectionPoints have been used to define the extents
    if (
      options.numSlicesToProject &&
      !data.cachedStats?.projectionPoints?.length
    ) {
      boundsIJK = extend2DBoundingBoxInViewAxis(
        boundsIJK,
        options.numSlicesToProject
      );
    }

    boxes.push(boundsIJK);
  });

  // The enclosing box of all selected ROIs in the destination grid.
  if (!boxes.length) return;
  return boxes.reduce((bounds, box) => {
    for (let axis = 0; axis < 3; axis++) {
      bounds[axis][0] = Math.min(bounds[axis][0], box[axis][0]);
      bounds[axis][1] = Math.max(bounds[axis][1], box[axis][1]);
    }
    return bounds;
  });
}

export default getBoundsIJKFromRectangleAnnotations;
