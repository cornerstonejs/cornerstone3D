/** Match the worker output and the cached mask. A cast to byte would turn
 * 256 into background and 257 into a different segment. */
export function labelArray(indices: Iterable<number>) {
  // A native surface may explicitly erase with background (0).
  let wide = false;
  for (const value of indices) {
    if (!Number.isInteger(value) || value < 0 || value > 65535) {
      throw new RangeError(
        'A derived labelmap requires label values from 0 to 65535'
      );
    }
    if (value > 255) wide = true;
  }
  return wide ? Uint16Array : Uint8Array;
}
