import type { Types } from '@cornerstonejs/core';

import type { vtkImageData } from '@kitware/vtk.js/Common/DataModel/ImageData';
import { vec3 } from 'gl-matrix';
import type { BoundsIJK } from '../types';
import { getBoundingBoxAroundShapeIJK } from './boundingBox';
import getViewportICamera from './getViewportICamera';

type SphereBoundsInfo = {
  boundsIJK: BoundsIJK;
  centerWorld: Types.Point3;
  radiusWorld: number;
  topLeftWorld: Types.Point3;
  bottomRightWorld: Types.Point3;
};

function _getSphereBoundsInfo(
  circlePoints: [Types.Point3, Types.Point3],
  imageData: vtkImageData,
  directionVectors
): {
  boundsIJK: BoundsIJK;
  centerWorld: Types.Point3;
  radiusWorld: number;
  topLeftWorld: Types.Point3;
  bottomRightWorld: Types.Point3;
} {
  const [bottom, top] = circlePoints;

  // Sphere center in world
  const centerWorld = vec3.fromValues(
    (bottom[0] + top[0]) / 2,
    (bottom[1] + top[1]) / 2,
    (bottom[2] + top[2]) / 2
  );

  // sphere radius in world
  const radiusWorld = vec3.distance(bottom, top) / 2;

  const { boundsIJK, topLeftWorld, bottomRightWorld } = _computeBoundsIJK(
    imageData,
    directionVectors,
    centerWorld,
    radiusWorld
  );

  return {
    boundsIJK,
    centerWorld: centerWorld as Types.Point3,
    radiusWorld,
    topLeftWorld: topLeftWorld as Types.Point3,
    bottomRightWorld: bottomRightWorld as Types.Point3,
  };
}

/**
 * Returns the bounds, center, radius and top-left/bottom-right coordinates of a
 * sphere for a given circle and imageData. The region of interest will be an
 * accurate approximation of the sphere using the direction vectors from imageData.
 *
 * @privateRemarks great circle also known as orthodrome is the intersection of
 * the sphere and the plane that passes through the center of the sphere
 *
 * @param imageData - Volume imageData
 * @param circlePoints - Bottom and top points of the great circle in world coordinates
 */
function getSphereBoundsInfo(
  circlePoints: [Types.Point3, Types.Point3],
  imageData: vtkImageData
): SphereBoundsInfo {
  const direction = imageData.getDirection();
  const rowCosine = vec3.fromValues(direction[0], direction[1], direction[2]);
  const columnCosine = vec3.fromValues(
    direction[3],
    direction[4],
    direction[5]
  );
  const viewPlaneNormal = vec3.cross(vec3.create(), columnCosine, rowCosine);
  vec3.normalize(viewPlaneNormal, viewPlaneNormal);
  if (
    vec3.dot(viewPlaneNormal, [direction[6], direction[7], direction[8]]) > 0
  ) {
    vec3.negate(viewPlaneNormal, viewPlaneNormal);
  }

  const directionVectors = {
    row: rowCosine as Types.Point3,
    column: columnCosine as Types.Point3,
    normal: viewPlaneNormal as Types.Point3,
  };

  return _getSphereBoundsInfo(circlePoints, imageData, directionVectors);
}

/**
 * Returns the bounds, center, radius and top-left/bottom-right coordinates of a
 * sphere for a given circle, imageData and a viewport. The region of interest
 * will be an accurate approximation of the sphere (using viewport camera)
 *
 * @privateRemarks great circle also known as orthodrome is the intersection of
 * the sphere and the plane that passes through the center of the sphere
 *
 * @param imageData - Volume imageData
 * @param circlePoints - Bottom and top points of the great circle in world coordinates
 * @param viewport - Viewport
 */
function getSphereBoundsInfoFromViewport(
  circlePoints: [Types.Point3, Types.Point3],
  imageData: vtkImageData,
  viewport
): SphereBoundsInfo {
  if (!viewport) {
    throw new Error(
      'viewport is required in order to calculate the sphere bounds'
    );
  }

  const camera = getViewportICamera(viewport);

  if (!camera.viewUp || !camera.viewPlaneNormal) {
    throw new Error(
      'viewport view plane is required in order to calculate the sphere bounds'
    );
  }

  // Calculate viewRight from the camera, this will get used in order to
  // calculate circles topLeft and bottomRight on different planes of intersection
  // between sphere and viewPlane
  const viewUp = vec3.fromValues(
    camera.viewUp[0],
    camera.viewUp[1],
    camera.viewUp[2]
  );
  const viewPlaneNormal = vec3.fromValues(
    camera.viewPlaneNormal[0],
    camera.viewPlaneNormal[1],
    camera.viewPlaneNormal[2]
  );
  const viewRight = vec3.create();

  vec3.cross(viewRight, viewUp, viewPlaneNormal);

  const directionVectors = {
    row: viewRight as Types.Point3,
    normal: viewPlaneNormal as Types.Point3,
    column: vec3.negate(vec3.create(), viewUp) as Types.Point3,
  };

  return _getSphereBoundsInfo(circlePoints, imageData, directionVectors);
}

function _computeBoundsIJK(
  imageData,
  directionVectors,
  centerWorld,
  radiusWorld
) {
  const dimensions = imageData.getDimensions() as Types.Point3;
  const {
    row: rowCosine,
    column: columnCosine,
    normal: vecNormal,
  } = directionVectors;

  const topLeftWorld = vec3.create();
  const bottomRightWorld = vec3.create();
  vec3.scaleAndAdd(topLeftWorld, centerWorld, vecNormal, radiusWorld);
  vec3.scaleAndAdd(bottomRightWorld, centerWorld, vecNormal, -radiusWorld);

  vec3.scaleAndAdd(topLeftWorld, topLeftWorld, columnCosine, -radiusWorld);
  vec3.scaleAndAdd(
    bottomRightWorld,
    bottomRightWorld,
    columnCosine,
    radiusWorld
  );

  // go in the direction of viewRight with the value of radius
  vec3.scaleAndAdd(topLeftWorld, topLeftWorld, rowCosine, -radiusWorld);
  vec3.scaleAndAdd(bottomRightWorld, bottomRightWorld, rowCosine, radiusWorld);

  // The extremum along one index is the radius times the length of
  // that row of the inverse transform. A single diagonal of the world
  // box can miss the extremum on a rotated or sheared grid.
  const inverse = imageData.getWorldToIndex();
  const center = imageData.worldToIndex(centerWorld);
  const extent = [0, 1, 2].map(
    (axis) =>
      radiusWorld *
      Math.hypot(inverse[axis], inverse[axis + 4], inverse[axis + 8])
  );
  const corners = [-1, 1].map(
    (sign) =>
      extent.map((r, axis) =>
        Math.round(center[axis] + sign * r)
      ) as Types.Point3
  );
  const boundsIJK = getBoundingBoxAroundShapeIJK(corners, dimensions);

  return { boundsIJK, topLeftWorld, bottomRightWorld };
}

export { getSphereBoundsInfo, getSphereBoundsInfoFromViewport };
export type { SphereBoundsInfo };
