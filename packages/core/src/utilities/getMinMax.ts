import { wordsOf } from './byteArray';

/** Find the range of a frame, including sparse masks and decoded color data. */
export default function getMinMax(pixels: ArrayLike<number>): {
  min: number;
  max: number;
} {
  const words = wordsOf(pixels);
  if (words?.length) {
    // Skip background four bytes at a time. Stop once the range covers
    // every possible byte value.
    let min = 255;
    let max = 0;
    for (let group = 0; group < words.length; group++) {
      const word = words[group];
      if (word === 0) {
        min = 0;
        continue;
      }
      // The range is independent of the byte order of the host.
      const a = word & 255;
      const b = (word >>> 8) & 255;
      const c = (word >>> 16) & 255;
      const d = word >>> 24;
      min = Math.min(min, a, b, c, d);
      max = Math.max(max, a, b, c, d);
      if (max === 255 && (min === 0 || words[group + 1] === 0)) {
        return { min: 0, max: 255 };
      }
    }
    return { min, max };
  }

  // Color canvas data are clamped bytes. Check for the full range once per
  // block. Signed, wider and floating point data always need a complete pass.
  let min = pixels[0];
  let max = pixels[0];
  const bytes =
    pixels instanceof Uint8ClampedArray || pixels instanceof Uint8Array;
  const step = bytes ? 4096 : pixels.length;
  for (let start = 1; start < pixels.length; start += step) {
    const end = Math.min(start + step, pixels.length);
    for (let i = start; i < end; i++) {
      const value = pixels[i];
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
    if (min === 0 && max === 255) break;
  }
  return { min, max };
}
