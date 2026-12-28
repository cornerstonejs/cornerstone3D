import type { BoundsIJK, PixelDataTypedArray, Point2, Point3 } from '../types';

/**
 * Inclusive bounds of each requested label, in the coordinates of a slice or
 * volume. Missing labels have no entry. Padding belongs to the caller.
 * @internal
 */
export function findSegmentBounds(
  pixels: PixelDataTypedArray,
  [width, height, depth = 1]: Point2 | Point3,
  labels: readonly number[]
): Map<number, BoundsIJK> {
  const bounds = new Map<number, BoundsIJK>();
  const wanted = new Set(labels);
  const length = width * height * depth;
  if (!wanted.size || !length) return bounds;

  // Runs arrive in slice order, so the current k is always the last one.
  function include(label: number, row: number, left: number, right: number) {
    const j = row % height;
    const k = Math.floor(row / height);
    const box = bounds.get(label);
    if (!box) {
      bounds.set(label, [
        [left, right],
        [j, j],
        [k, k],
      ]);
      return;
    }
    box[0][0] = Math.min(box[0][0], left);
    box[0][1] = Math.max(box[0][1], right);
    box[1][0] = Math.min(box[1][0], j);
    box[1][1] = Math.max(box[1][1], j);
    box[2][1] = k;
  }

  if (wanted.size === 1) {
    // Skip empty rows in a binary mask. Only the endpoints of each row matter.
    const label = labels[0];
    let first = pixels.indexOf(label);
    while (first >= 0 && first < length) {
      const start = first - (first % width);
      const last = pixels.lastIndexOf(label, start + width - 1);
      include(label, start / width, first - start, last - start);
      first = pixels.indexOf(label, start + width);
    }
  } else {
    // Visit each run once, regardless of the number of segments.
    for (let start = 0; start < length; start += width) {
      for (let i = 0, next = 0; i < width; i = next) {
        const label = pixels[start + i];
        do next++;
        while (next < width && pixels[start + next] === label);
        if (wanted.has(label)) include(label, start / width, i, next - 1);
      }
    }
  }
  return bounds;
}
