/**
 * Bits that are packed into bytes as DICOM packs 1-bit Pixel Data (PS3.5 §8.1.1):
 * the first pixel is the lowest bit of the first byte.
 *
 * Both functions go from byte to byte. They do not work out a byte from the
 * position of its bit with `>> 3`: that operator works on 32 bits, and a position
 * in the masks of a large study, or in one very large frame, is longer.
 */

/**
 * Sets the bit of each marked pixel, for a frame that starts at `firstBit`.
 *
 * @returns the number of pixels of the frame, which is where the next one starts
 */
export function packFrame(
  packed: Uint8Array,
  firstBit: number,
  frame: ArrayLike<number>
): number {
  let byte = Math.floor(firstBit / 8);
  let bit = 1 << firstBit % 8;
  let pixel = 0;

  for (; pixel < frame.length; pixel++) {
    if (frame[pixel]) {
      packed[byte] |= bit;
    }
    bit <<= 1;
    if (bit > 0x80) {
      bit = 1;
      byte++;
    }
  }

  return pixel;
}

/** Reads a frame that starts at `firstBit`, one byte with 0 or 1 for each pixel. */
export function unpackFrame(
  packed: Uint8Array,
  firstBit: number,
  numberOfPixels: number
): Uint8Array {
  const frame = new Uint8Array(numberOfPixels);
  let byte = Math.floor(firstBit / 8);
  let bit = 1 << firstBit % 8;

  for (let pixel = 0; pixel < numberOfPixels; pixel++) {
    frame[pixel] = packed[byte] & bit ? 1 : 0;
    bit <<= 1;
    if (bit > 0x80) {
      bit = 1;
      byte++;
    }
  }

  return frame;
}
