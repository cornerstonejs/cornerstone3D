import type { Types } from '@cornerstonejs/core';

/** Where the pixels of an image lie in the world, and how far apart. */
export type WorldGrid = {
  dimensions: Types.Point3;
  direction: Types.Mat3;
  spacing: Types.Point3;
  origin: Types.Point3;
};

/**
 * The grid of an image in the world, from the object that converts its world
 * points: `image.imageData`.
 *
 * `image.spacing` is the size of a pixel in millimetres, which gives a length
 * its unit. It is the step of the grid only where the world is in millimetres.
 * The world point of a video is the pixel itself, so its steps are one whatever
 * size the file gives a pixel. Read the grid here to place a pixel in the
 * world, and `image.spacing` to turn pixels into millimetres.
 */
export default function getWorldGrid(
  image: WorldGrid & {
    imageData?: (Types.IImageData | Types.CPUIImageData)['imageData'];
  }
): WorldGrid {
  const { dimensions, imageData } = image;

  return {
    dimensions,
    direction: imageData?.getDirection?.() ?? image.direction,
    spacing: imageData?.getSpacing?.() ?? image.spacing,
    // The image data of a stack has no `getOrigin`.
    origin:
      (imageData?.indexToWorld?.([0, 0, 0]) as Types.Point3) ?? image.origin,
  };
}
