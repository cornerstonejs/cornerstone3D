import { findSegmentBounds } from '@cornerstonejs/core/utilities/findSegmentBounds';
import type { Types } from '@cornerstonejs/core';

/** A binary image, 1 in the segment, and its place in the world. */
export type SegmentMask = {
  mask: Uint8Array;
  geometry: {
    dimensions: Types.Point3;
    origin: Types.Point3;
    spacing: Types.Point3;
    direction: Types.Mat3;
  };
};

/** An answer of the filter that is no mask of the part that it got. */
export class InvalidPartError extends RangeError {}

/** Refuses what a mask of bytes would hide: 257 and 1.75 both turn into 1. */
function requireMask(values: ArrayLike<number>, length: number) {
  if (values.length !== length) {
    throw new InvalidPartError('Result dimensions must match the segment mask');
  }
  for (let i = 0; i < length; i++) {
    if (values[i] !== 0 && values[i] !== 1) {
      throw new InvalidPartError('Expected a binary segment mask');
    }
  }
}

/**
 * Cuts the part out of a mask that the interpolation of the segment can reach.
 * The result is the same as with the whole mask, for a fraction of the work.
 *
 * The filter works on the box around the segment. It moves two contours toward
 * each other, by less than the size of that box, so what it fills can lie beside
 * the box. A border as wide as the box holds all of it. With a border of one
 * voxel a contour with a long tail loses voxels.
 *
 * @returns the part, and `paste` that puts a filtered part back into the mask, or
 * throws an `InvalidPartError` and leaves the mask as it is. Nothing when the
 * segment is empty, or when the part would be the whole mask.
 */
export function cropToSegment(
  whole: SegmentMask
): (SegmentMask & { paste(filtered: ArrayLike<number>): void }) | undefined {
  const { mask, geometry } = whole;
  const { dimensions, origin, spacing, direction } = geometry;
  const bounds = findSegmentBounds(mask, dimensions, [1]).get(1);

  if (!bounds) {
    return;
  }

  const start = bounds.map(([first, last]) =>
    Math.max(0, first - (last - first + 1))
  );
  const size = bounds.map(
    ([first, last], axis) =>
      Math.min(dimensions[axis], last + 1 + (last - first + 1)) - start[axis]
  ) as Types.Point3;

  if (size.every((length, axis) => length === dimensions[axis])) {
    return;
  }

  const [columns, rows, slices] = size;
  const part = new Uint8Array(columns * rows * slices);

  /** Visits each row of the part, with where it starts in the mask and there. */
  function forEachRow(visit: (inMask: number, inPart: number) => void) {
    for (let k = 0; k < slices; k++) {
      for (let j = 0; j < rows; j++) {
        const row = (start[2] + k) * dimensions[1] + start[1] + j;

        visit(row * dimensions[0] + start[0], (k * rows + j) * columns);
      }
    }
  }

  forEachRow((inMask, inPart) =>
    part.set(mask.subarray(inMask, inMask + columns), inPart)
  );

  return {
    mask: part,
    geometry: {
      dimensions: size,
      origin: origin.map((value, d) =>
        start.reduce(
          (sum, index, axis) =>
            sum + index * spacing[axis] * direction[3 * axis + d],
          value
        )
      ) as Types.Point3,
      spacing,
      direction,
    },
    paste(filtered) {
      requireMask(filtered, part.length);
      forEachRow((inMask, inPart) => {
        for (let i = 0; i < columns; i++) {
          mask[inMask + i] = filtered[inPart + i];
        }
      });
    },
  };
}
