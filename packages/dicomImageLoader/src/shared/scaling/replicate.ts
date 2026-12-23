/**
 * Handle replicate scaling.  Use this function for samplesPerPixel>1.
 * A color frame keeps its layout: the samples of a pixel side by side, or one
 * plane for each sample (planarConfiguration 1).
 */

export default function replicate(src, dest) {
  const {
    rows: srcRows,
    columns: srcColumns,
    pixelData: srcData,
    samplesPerPixel = 1,
    planarConfiguration,
  } = src;
  const { rows, columns, pixelData } = dest;

  const planar = planarConfiguration === 1;
  const pixelStep = planar ? 1 : samplesPerPixel;
  const srcSampleStep = planar ? srcRows * srcColumns : 1;
  const sampleStep = planar ? rows * columns : 1;

  const xSrc1Off = [];

  // Precompute offsets
  for (let x = 0; x < columns; x++) {
    // A single destination column maps to the first source column (avoids 0/0)
    const xSrc = columns > 1 ? (x * (srcColumns - 1)) / (columns - 1) : 0;
    xSrc1Off[x] = Math.floor(xSrc) * pixelStep;
  }

  for (let y = 0; y < rows; y++) {
    const ySrc = rows > 1 ? (y * (srcRows - 1)) / (rows - 1) : 0;
    const ySrc1Off = Math.floor(ySrc) * srcColumns * pixelStep;
    const yOff = y * columns * pixelStep;

    for (let x = 0; x < columns; x++) {
      for (let sample = 0; sample < samplesPerPixel; sample++) {
        pixelData[yOff + x * pixelStep + sample * sampleStep] =
          srcData[ySrc1Off + xSrc1Off[x] + sample * srcSampleStep];
      }
    }
  }
  return pixelData;
}
