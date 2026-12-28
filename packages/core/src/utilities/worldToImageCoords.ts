import { vec3 } from 'gl-matrix';
import { get } from '../metaData';
import type { Point2, Point3 } from '../types';
import { getImageFrame } from './imageFrame';

/**
 * Given the imageId, and 3d coordinates on the world space, it returns the continuous
 * image coordinates (IJ) on the image space. The image space is
 * defined with [0,0] being on the top left corner of the top left pixel,
 * the [1,1] being on the bottom right corner of the top left pixel.
 * @param imageId - The image id
 * @param worldCoords - The 3d coordinates on the world.
 * @returns The 2d coordinates on the image.
 *
 */
function worldToImageCoords(
  imageId: string,
  worldCoords: Point3
): Point2 | undefined {
  const imagePlaneModule = get('imagePlaneModule', imageId);

  if (!imagePlaneModule) {
    throw new Error(`No imagePlaneModule found for imageId: ${imageId}`);
  }

  const { pixelSpacing, rowPixelSpacing, columnPixelSpacing } =
    imagePlaneModule;
  // The plane that the image is drawn in, also when its metadata is not valid.
  const { columnCosines, rowCosines, origin } = getImageFrame(imagePlaneModule);
  const offset = vec3.sub([0, 0, 0], worldCoords, origin);
  // SCOORD x advances along a row, by one column at a time. The origin
  // is the centre of the first pixel, half a pixel from the top left.
  return [
    vec3.dot(offset, rowCosines) /
      (columnPixelSpacing || pixelSpacing?.[1] || 1) +
      0.5,
    vec3.dot(offset, columnCosines) /
      (rowPixelSpacing || pixelSpacing?.[0] || 1) +
      0.5,
  ];
}

export default worldToImageCoords;
