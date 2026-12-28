import type { Types } from '@cornerstonejs/core';
import type { LutType } from '../types';
import getMinMax from '../shared/getMinMax';
import getPixelDataTypeFromMinMax, {
  pixelArrayTypes,
  validatePixelDataType,
} from '../shared/getPixelDataTypeFromMinMax';

/**
 * Puts the pixels of a decoded frame through an item of the Modality LUT
 * Sequence (0028,3000), in place of the rescale slope and intercept, which a
 * file with the sequence does not have (PS3.3 C.11.1). The first entry of the
 * table is for the first value mapped; a value outside the table takes its
 * first or its last entry. So the picture, the probe and the statistics all
 * read the same modality values.
 *
 * The values are written to a new array: of the requested type when it holds
 * them, else of the narrowest one that does.
 *
 * @param imageFrame - The decoded frame, whose pixels and extrema change.
 * @param modalityLUT - The item, with its table as numbers.
 * @param requestedType - The name of the array type that the caller asked for.
 */
export default function applyModalityLUTSequence(
  imageFrame: Types.IImageFrame,
  { lut, firstValueMapped = 0 }: LutType,
  requestedType?: string
): void {
  const stored = imageFrame.pixelData;
  const last = lut.length - 1;
  const values = new Float64Array(stored.length);

  for (let i = 0; i < stored.length; i++) {
    const entry = Math.round(stored[i]) - firstValueMapped;

    values[i] = lut[Math.max(0, Math.min(last, entry))];
  }

  const { min, max } = getMinMax(values);
  const requested = pixelArrayTypes[requestedType];
  const Type = validatePixelDataType(min, max, requested)
    ? requested
    : getPixelDataTypeFromMinMax(min, max);

  imageFrame.pixelData = Type.from(values) as Types.PixelDataTypedArray;
  imageFrame.pixelDataLength = values.length;
  imageFrame.smallestPixelValue = min;
  imageFrame.largestPixelValue = max;
}
