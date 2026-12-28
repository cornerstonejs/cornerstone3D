import now from './now';
import type { IImage } from '../../../../types';

/**
 * This function transforms stored pixel values into a canvas image data buffer
 * by using a LUT.  This is the most performance sensitive code in cornerstone and
 * we use a special trick to make this go as fast as possible.  Specifically we
 * use the alpha channel only to control the luminance rather than the red, green and
 * blue channels which makes it over 3x faster. The canvasImageDataData buffer needs
 * to be previously filled with white pixels.
 *
 * NOTE: Attribution would be appreciated if you use this technique!
 *
 * @param {Image} image A Cornerstone Image Object
 * @param {Array} lut Lookup table array
 * @param {Uint8ClampedArray} canvasImageDataData canvasImageData.data buffer filled with white pixels
 *
 * @returns {void}
 * @memberof Internal
 */
export default function (
  image: IImage,
  lutFunction: (value: number) => number,
  canvasImageDataData: Uint8ClampedArray,
  useAlphaChannel = true
): void {
  let start = now();
  const pixelData = image.voxelManager.getScalarData();

  image.stats.lastGetPixelDataTime = now() - start;

  start = now();
  for (let i = 0, j = 0; i < pixelData.length; i++, j += 4) {
    const value = lutFunction(pixelData[i]);
    if (useAlphaChannel) canvasImageDataData[j + 3] = value;
    else {
      canvasImageDataData[j] =
        canvasImageDataData[j + 1] =
        canvasImageDataData[j + 2] =
          value;
      canvasImageDataData[j + 3] = 255;
    }
  }
  image.stats.lastStoredPixelDataToCanvasImageDataTime = now() - start;
}
