import type { Types } from '@cornerstonejs/core';

/** These carry the allocated words as they are: every bit, at its place. */
const RAW_WORDS = new Set([
  '1.2.840.10008.1.2',
  '1.2.840.10008.1.2.1',
  '1.2.840.10008.1.2.2',
  '1.2.840.10008.1.2.1.98',
  '1.2.840.10008.1.2.1.99',
  '1.2.840.10008.1.2.8.1',
  '1.2.840.10008.1.2.5',
]);

/**
 * These codecs return exactly the samples that were encoded, so a bit above
 * Bits Stored was in the source. JPEG Lossless and JPEG-LS Lossless.
 */
const EXACT_SAMPLES = new Set([
  '1.2.840.10008.1.2.4.57',
  '1.2.840.10008.1.2.4.70',
  '1.2.840.10008.1.2.4.80',
]);

/**
 * Takes the stored field, the bits from High Bit down to Bits Stored, out of
 * each allocated grayscale sample.
 *
 * The other bits are not part of the value (PS3.5 8.1.1). Older files keep
 * overlays there. Left in place, they change the value of the pixel and the
 * range of the image. The worker sign extends signed samples afterwards, which
 * already drops the bits above the field.
 *
 * Lossy and wavelet codecs are left out: a sample a little above the largest
 * stored value is an overshoot there, and a mask would turn white into black.
 */
export default function normalizeStoredPixelData(
  imageFrame: Types.IImageFrame,
  transferSyntax: string
): void {
  const { pixelData, bitsAllocated, bitsStored, samplesPerPixel } = imageFrame;
  const isRaw = RAW_WORDS.has(transferSyntax);

  if (
    (!isRaw && !EXACT_SAMPLES.has(transferSyntax)) ||
    samplesPerPixel > 1 ||
    // Packed bits, or bits that are unpacked already.
    bitsAllocated === 1 ||
    // Float pixel data has no Bits Stored.
    pixelData instanceof Float32Array ||
    pixelData instanceof Float64Array ||
    !(bitsStored > 0 && bitsStored < bitsAllocated && bitsStored < 32)
  ) {
    return;
  }

  const highBit = imageFrame.highBit ?? bitsStored - 1;
  const lowBit = highBit - bitsStored + 1;
  // A High Bit that leaves no room for the field is a mistake in the file.
  const shift = lowBit > 0 && highBit < bitsAllocated ? lowBit : 0;

  if (shift && !isRaw) {
    // Codecs return aligned samples, whatever High Bit says.
    return;
  }

  if (!shift && imageFrame.pixelRepresentation === 1) {
    return;
  }

  const mask = 2 ** bitsStored - 1;
  // Native pixel data is a view of the bytes of the caller. A second mask
  // changes nothing there, but a second shift would.
  const normalized = shift
    ? (pixelData.slice() as Types.PixelDataTypedArray)
    : pixelData;

  for (let i = 0; i < normalized.length; i++) {
    normalized[i] = (normalized[i] >>> shift) & mask;
  }

  imageFrame.pixelData = normalized;
}
