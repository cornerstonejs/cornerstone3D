import type { IImage, PixelDataTypedArray } from '../types';
import getModalityLut from '../RenderingEngine/helpers/cpuFallback/rendering/getModalityLut';
import VoxelManager from './VoxelManager';

/**
 * Puts the pixels of an image through its `modalityLUT`, once. A viewport, a
 * probe and the statistics read the pixels of an image as modality values, so
 * a table that an image loader leaves on its image would have no effect.
 *
 * The values are written to a new array, because the loader may hand out the
 * array of its own copy again, and the image loses the table and its slope and
 * intercept, so that nothing applies them a second time. A colour image and an
 * image whose values were rescaled already have no use for a table, and an
 * image that was loaded with `preScale: { enabled: false }` keeps its stored
 * values.
 *
 * @internal
 */
export function applyModalityLUT(image: IImage): void {
  const { modalityLUT } = image;

  if (
    !modalityLUT?.lut?.length ||
    image.color ||
    image.numberOfComponents > 1 ||
    image.isPreScaled ||
    image.preScale?.scaled ||
    image.preScale?.enabled === false
  ) {
    return;
  }

  const stored = image.voxelManager?.getScalarData() ?? image.getPixelData();
  const toModalityValue = getModalityLut(1, 0, modalityLUT);
  const values = new Float32Array(stored.length);
  let min = Infinity;
  let max = -Infinity;
  let isWhole = true;

  for (let i = 0; i < values.length; i++) {
    const value = toModalityValue(stored[i]);

    values[i] = value;
    min = Math.min(min, value);
    max = Math.max(max, value);
    isWhole &&= Number.isInteger(value);
  }

  const data: PixelDataTypedArray =
    isWhole && min >= 0 && max <= 65535
      ? max <= 255
        ? Uint8Array.from(values)
        : Uint16Array.from(values)
      : values;

  image.voxelManager = VoxelManager.createImageVoxelManager({
    width: image.width,
    height: image.height,
    numberOfComponents: 1,
    scalarData: data,
  });
  image.getPixelData = () => data;
  if (image.imageFrame) {
    image.imageFrame.pixelData = data;
  }
  image.dataType = data.constructor.name as IImage['dataType'];
  image.sizeInBytes = data.byteLength;
  image.minPixelValue = min;
  image.maxPixelValue = max;
  image.slope = 1;
  image.intercept = 0;
  image.modalityLUT = undefined;
  image.cachedLut = undefined;
}
