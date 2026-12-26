import type vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import type { IImage, Point3 } from '../../../types';
import { getImageDataMetadata } from '../../../utilities/getImageDataMetadata';
import { layIntoPlane } from '../../../utilities/layIntoPlane';

/**
 * Lays the image of a frame actor into the plane of a view (`layIntoPlane`): an
 * image that lies there may be turned a little against it.
 *
 * @param frame - The image, and the image data of its actor
 * @returns How far the image has to move along the view to lie on the plane
 */
export function layFrameIntoPlane(
  {
    currentImage,
    imageData,
  }: { currentImage: IImage; imageData: vtkImageData },
  {
    focalPoint,
    viewPlaneNormal,
  }: { focalPoint: Point3; viewPlaneNormal: Point3 }
): number {
  const { direction, origin, spacing } = getImageDataMetadata(currentImage);
  const laid = layIntoPlane(
    {
      xDirection: [direction[0], direction[1], direction[2]],
      yDirection: [direction[3], direction[4], direction[5]],
      spacing: [spacing[0], spacing[1]],
    },
    viewPlaneNormal
  );

  imageData.setSpacing([laid.spacing[0], laid.spacing[1], spacing[2]]);
  imageData.setDirection([
    ...laid.xDirection,
    ...laid.yDirection,
    ...laid.zDirection,
  ]);

  return [0, 1, 2].reduce(
    (sum, axis) =>
      sum + (focalPoint[axis] - origin[axis]) * viewPlaneNormal[axis],
    0
  );
}
