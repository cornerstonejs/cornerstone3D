import type { IImage, PixelDataTypedArray } from '../types';
import VoxelManager from './VoxelManager';

/**
 * Converts a color image that holds RGBA pixels to RGB in place, because the
 * GPU paths draw color images with three components. An application gets RGBA
 * pixels when it loads an image with `useRGBA`.
 *
 * The length of the pixel data decides, not `image.rgba`: the flag can be set
 * on RGB pixels. The voxel manager, `getPixelData`, `numberOfComponents` and
 * `rgba` change together, and the type of the array stays. A second call does
 * nothing.
 *
 * @internal
 */
export function normalizeRGBAImageToRGB(image: IImage): void {
  if (!image?.color || !image.voxelManager) {
    return;
  }

  const pixelData = image.voxelManager.getScalarData() as PixelDataTypedArray;
  const numPixels = image.columns * image.rows;

  if (pixelData.length !== numPixels * 4) {
    return;
  }

  const ArrayType = pixelData.constructor as new (
    length: number
  ) => PixelDataTypedArray;
  const rgb = new ArrayType(numPixels * 3);

  for (let i = 0, source = 0, target = 0; i < numPixels; i++, source += 4) {
    rgb[target++] = pixelData[source];
    rgb[target++] = pixelData[source + 1];
    rgb[target++] = pixelData[source + 2];
  }

  const voxelManager = VoxelManager.createImageVoxelManager({
    width: image.columns,
    height: image.rows,
    scalarData: rgb,
    numberOfComponents: 3,
  });

  image.voxelManager = voxelManager;
  image.getPixelData = () =>
    voxelManager.getScalarData() as PixelDataTypedArray;
  image.numberOfComponents = 3;
  image.rgba = false;

  // The frame of the DICOM image loader refers to the same pixels. Without
  // this the RGBA copy would stay in memory next to the RGB one.
  if (image.imageFrame?.pixelData === pixelData) {
    image.imageFrame.pixelData = rgb;
    image.imageFrame.pixelDataLength = rgb.length;
  }
}
