import type { Types } from '@cornerstonejs/core';

/**
 * A box of pixels, and which of them belong to the region: all of them when
 * it does not say, as for a region along the rows.
 */
type RegionPixels = {
  x: number;
  y: number;
  width: number;
  height: number;
  isInRegion?: (column: number, row: number) => boolean;
};

const dot = (a: Types.Point2, b: Types.Point2) => a[0] * b[0] + a[1] * b[1];

/**
 * The pixels that a rectangle touches, also only in part. The rectangle can
 * lie at an angle to the rows, as one drawn on a turned view does. The box is
 * empty for a rectangle outside the image.
 *
 * @param corners - The corners as column and row, with fractions: a whole
 * number is the centre of a pixel. The second and the third are the
 * neighbours of the first.
 * @param columns - The number of columns of the image
 * @param rows - The number of rows of the image
 */
function getRegionPixels(
  corners: Types.Point2[],
  columns: number,
  rows: number
): RegionPixels {
  const [first, second, third] = corners;
  const [x, lastX] = getTouchedRange(corners, 0, columns);
  const [y, lastY] = getTouchedRange(corners, 1, rows);
  // Two rectangles touch when no line along a side of either lies between
  // them. The box covers the sides of the pixel, and the sides of a region
  // that is not turned.
  const sides = [second, third]
    .map((corner): Types.Point2 => [corner[0] - first[0], corner[1] - first[1]])
    .filter((side) => side.every((length) => Math.abs(length) > 1e-6))
    .map(([sideX, sideY]) => {
      const normal: Types.Point2 = [-sideY, sideX];
      const depths = corners.map((corner) => dot(corner, normal));
      const halfPixel = (Math.abs(normal[0]) + Math.abs(normal[1])) / 2;

      return {
        normal,
        min: Math.min(...depths) - halfPixel,
        max: Math.max(...depths) + halfPixel,
      };
    });

  return {
    x,
    y,
    width: Math.max(lastX - x + 1, 0),
    height: Math.max(lastY - y + 1, 0),
    ...(sides.length && {
      isInRegion: (column, row) =>
        sides.every(({ normal, min, max }) => {
          const depth = column * normal[0] + row * normal[1];

          return depth >= min && depth <= max;
        }),
    }),
  };
}

/** The first and the last pixel of an image that points reach along an axis. */
function getTouchedRange(
  points: Types.Point2[],
  axis: 0 | 1,
  size: number
): [number, number] {
  const values = points.map((point) => point[axis]);

  return [
    Math.max(Math.ceil(Math.min(...values) - 0.5), 0),
    Math.min(Math.floor(Math.max(...values) + 0.5), size - 1),
  ];
}

export { getRegionPixels };
