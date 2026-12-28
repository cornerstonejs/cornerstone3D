/**
 * Performs a bilinear scaling, both scaling up and scaling down.
 * Only supports 1 channel per pixel (grayscale)
 * @param src - src image frame to get map from
 * @param dest - dest image frame to write to
 * @returns destination data buffer
 */
export default function bilinear(src, dest) {
  const {
    rows: srcRows,
    columns: srcColumns,
    pixelData: srcData,
    samplesPerPixel = 1,
    photometricInterpretation,
  } = src;
  const { rows, columns, pixelData } = dest;

  if (samplesPerPixel !== 1) {
    throw new Error(
      `bilinear scaling supports samplesPerPixel 1 only, got ${samplesPerPixel}; use replicate scaling for color frames`
    );
  }
  // The mean of two palette indices is the index of an unrelated color.
  if (photometricInterpretation === 'PALETTE COLOR') {
    throw new Error(
      'bilinear scaling does not support PALETTE COLOR; use replicate scaling for color frames'
    );
  }

  const xSrc1Off = [];
  const xSrc2Off = [];
  const xFrac = [];

  // Precompute offsets
  for (let x = 0; x < columns; x++) {
    // A single destination column maps to the first source column (avoids 0/0)
    const xSrc = columns > 1 ? (x * (srcColumns - 1)) / (columns - 1) : 0;
    xSrc1Off[x] = Math.floor(xSrc);
    xSrc2Off[x] = Math.min(xSrc1Off[x] + 1, srcColumns - 1);
    xFrac[x] = xSrc - xSrc1Off[x];
  }

  for (let y = 0; y < rows; y++) {
    const ySrc = rows > 1 ? (y * (srcRows - 1)) / (rows - 1) : 0;
    const ySrc1Off = Math.floor(ySrc) * srcColumns;
    // Get the second offset, but duplicate the last row so the lookup works
    const ySrc2Off = Math.min(
      ySrc1Off + srcColumns,
      (srcRows - 1) * srcColumns
    );
    const yFrac = ySrc - Math.floor(ySrc);
    const yFracInv = 1 - yFrac;
    const yOff = y * columns;

    for (let x = 0; x < columns; x++) {
      // TODO - put the pXY into the data calculation
      const p00 = srcData[ySrc1Off + xSrc1Off[x]];
      const p10 = srcData[ySrc1Off + xSrc2Off[x]];
      const p01 = srcData[ySrc2Off + xSrc1Off[x]];
      const p11 = srcData[ySrc2Off + xSrc2Off[x]];
      const xFracInv = 1 - xFrac[x];

      pixelData[yOff + x] =
        (p00 * xFracInv + p10 * xFrac[x]) * yFracInv +
        (p01 * xFracInv + p11 * xFrac[x]) * yFrac;
    }
  }
  return pixelData;
}
