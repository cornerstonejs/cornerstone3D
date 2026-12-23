/**
 * Extracts the luminance values from a specified region of an image. A pixel
 * without a finite number (NaN) gives none.
 *
 * @param {Object} imageData - The image data object containing pixel information.
 * @param {Uint8Array} imageData.scalarData - The pixel data array.
 * @param {boolean} imageData.color - A flag indicating if the image is in color (true) or grayscale (false).
 * @param {number} imageData.columns - The number of columns (width) in the image.
 * @param {number} imageData.rows - The number of rows (height) in the image.
 * @param {number} x - The x-coordinate of the top-left corner of the region.
 * @param {number} y - The y-coordinate of the top-left corner of the region.
 * @param {number} width - The width of the region.
 * @param {number} height - The height of the region.
 * @param {Function} isInRegion - Whether the pixel of a column and a row of the image belongs to the region. All pixels of the box do when it is not given.
 * @returns {number[]} An array containing the luminance values of the specified region.
 */
function getLuminanceFromRegion(
  imageData,
  x,
  y,
  width,
  height,
  isInRegion?: (column: number, row: number) => boolean
) {
  const luminance = [];
  const { scalarData, color, columns, rows } = imageData;
  // A color image has 3 values per pixel, or 4 when it is RGBA.
  const components = color ? scalarData.length / (columns * rows) : 1;

  for (let row = y; row < y + height; row++) {
    for (let column = x; column < x + width; column++) {
      if (isInRegion && !isInRegion(column, row)) {
        continue;
      }

      const index = (row * columns + column) * components;
      const value = color
        ? 0.2126 * scalarData[index] +
          0.7152 * scalarData[index + 1] +
          0.0722 * scalarData[index + 2]
        : scalarData[index];

      if (Number.isFinite(value)) {
        luminance.push(value);
      }
    }
  }

  return luminance;
}

export { getLuminanceFromRegion };
