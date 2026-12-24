import type { ByteArray } from 'dicom-parser';
import type { Types } from '@cornerstonejs/core';
import { fetchLUTForInstance } from './fetchLUTForInstance';

function convertLUTto8Bit(lut: number[], shift: number) {
  const numEntries = lut.length;

  // Bytes have their final scale, also next to tables of 16-bit values.
  if ((lut as unknown) instanceof Uint8Array) {
    shift = 0;
  }

  const cleanedLUT = new Uint8ClampedArray(numEntries);

  for (let i = 0; i < numEntries; ++i) {
    cleanedLUT[i] = lut[i] >> shift;
  }

  return cleanedLUT;
}

/**
 * Convert pixel data with PALETTE COLOR Photometric Interpretation to RGB/RGBA
 * Note: Palette bulkdata must be loaded on the imageFrame before calling this function
 *
 * @param imageFrame - The ImageFrame to convert (must have palette data loaded)
 * @param colorBuffer - The buffer to write the converted pixel data to
 * @param useRGBA - Whether to output RGBA (true) or RGB (false)
 * @returns
 */
export default function convertPaletteColor(
  imageFrame: Types.IImageFrame,
  colorBuffer: ByteArray,
  useRGBA: boolean
): void {
  const numPixels = imageFrame.columns * imageFrame.rows;
  const pixelData = imageFrame.pixelData;

  const rData = imageFrame.redPaletteColorLookupTableData;
  const gData = imageFrame.greenPaletteColorLookupTableData;
  const bData = imageFrame.bluePaletteColorLookupTableData;

  if (!rData || !gData || !bData) {
    throw new Error(
      'The image does not have a complete color palette. R, G, and B palette data are required.'
    );
  }

  const len = rData.length;
  let palIndex = 0;
  let bufferIndex = 0;

  const start = imageFrame.redPaletteColorLookupTableDescriptor[1];
  const bitsStored = imageFrame.redPaletteColorLookupTableDescriptor[2];
  // Only shift down when descriptor says 16-bit and LUT actually has values > 255.
  // If LUT is 8-bit (all values ≤255) but descriptor says 16-bit, use shift 0 to avoid zeroing.
  // Check all three channels: one of them can stay ≤255 while the others use 16 bits.
  const has16BitValues = [rData, gData, bData].some((lut) =>
    lut.some((num) => num > 255)
  );
  const shift = bitsStored > 8 && has16BitValues ? 8 : 0;

  const rDataCleaned = convertLUTto8Bit(rData, shift);
  const gDataCleaned = convertLUTto8Bit(gData, shift);
  const bDataCleaned = convertLUTto8Bit(bData, shift);

  // A sample is an index into the tables. Some files mark their samples as
  // signed, and the decoders then give the upper half as negative numbers. Only
  // a table that starts at a negative value maps those.
  const indexMask =
    start >= 0 && imageFrame.bitsStored ? 2 ** imageFrame.bitsStored - 1 : 0;
  const toEntry = (sample: number) => {
    const index = sample < 0 && indexMask ? sample & indexMask : sample;

    return Math.min(Math.max(index - start, 0), len - 1);
  };

  if (useRGBA) {
    for (let i = 0; i < numPixels; ++i) {
      const value = toEntry(pixelData[palIndex++]);

      colorBuffer[bufferIndex++] = rDataCleaned[value];
      colorBuffer[bufferIndex++] = gDataCleaned[value];
      colorBuffer[bufferIndex++] = bDataCleaned[value];
      colorBuffer[bufferIndex++] = 255;
    }

    return;
  }

  for (let i = 0; i < numPixels; ++i) {
    const value = toEntry(pixelData[palIndex++]);

    colorBuffer[bufferIndex++] = rDataCleaned[value];
    colorBuffer[bufferIndex++] = gDataCleaned[value];
    colorBuffer[bufferIndex++] = bDataCleaned[value];
  }
}

/**
 * Convert pixel data with PALETTE COLOR Photometric Interpretation to RGB/RGBA
 * with automatic fetching of palette color lookup tables if not already loaded.
 * This is useful for users who want to convert palette color frames without
 * manually fetching the palette data first.
 *
 * @param imageFrame - The ImageFrame to convert
 * @param colorBuffer - The buffer to write the converted pixel data to
 * @param useRGBA - Whether to output RGBA (true) or RGB (false)
 * @returns Promise that resolves when conversion is complete
 */
export async function convertPaletteColorWithFetch(
  imageFrame: Types.IImageFrame,
  colorBuffer: ByteArray,
  useRGBA: boolean
): Promise<void> {
  // Fetch LUT data if needed (palette, modality, VOI)
  await fetchLUTForInstance(imageFrame);

  // Call the synchronous conversion function
  convertPaletteColor(imageFrame, colorBuffer, useRGBA);
}
