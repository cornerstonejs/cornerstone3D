import { vec3 } from 'gl-matrix';
import { get } from '../metaData';
import type { Point2, Point3 } from '../types';
import { getImageFrame } from './imageFrame';

/**
 * Given the imageId and a 2d coordinates on the image space with [0,0] being the top left corner
 * of the top left pixel, and options which includes the imageId, it returns the
 * 3d coordinates on the world space.
 * @param imageId - The image id
 * @param imageCoords - The 2d coordinates on the image
 * @returns The 3d coordinates on the world.
 *
 */
export default function imageToWorldCoords(
  imageId: string,
  imageCoords: Point2
): Point3 | undefined {
  const imagePlaneModule = get('imagePlaneModule', imageId);

  if (!imagePlaneModule) {
    throw new Error(`No imagePlaneModule found for imageId: ${imageId}`);
  }

  const { pixelSpacing, rowPixelSpacing, columnPixelSpacing } =
    imagePlaneModule;
  // The plane that the image is drawn in, also when its metadata is not valid.
  const { columnCosines, rowCosines, origin } = getImageFrame(imagePlaneModule);
  const world: Point3 = [0, 0, 0];
  // The horizontal coordinate counts columns and the vertical counts rows.
  // SCOORD (0.5, 0.5) is the centre of the first pixel.
  vec3.scaleAndAdd(
    world,
    origin,
    rowCosines,
    (columnPixelSpacing || pixelSpacing?.[1] || 1) * (imageCoords[0] - 0.5)
  );
  vec3.scaleAndAdd(
    world,
    world,
    columnCosines,
    (rowPixelSpacing || pixelSpacing?.[0] || 1) * (imageCoords[1] - 0.5)
  );
  return world;
}
