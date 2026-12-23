import { describe, expect, it } from '@jest/globals';
import { getSliceCanvasTransform } from '../src/RenderingEngine/Viewports/Planar/planarCpuSliceCanvas';

// Where a slice lands on the canvas, in the coordinates of a patient. Its corner
// is chosen in canvas pixels, and the slice and the camera are made from it.

const { cos, sin } = Math;
const CANVAS = { width: 101, height: 64 };
const AXIAL = [
  [1, 0, 0],
  [0, 1, 0],
];
const TILTED = [
  [cos(0.3), sin(0.3) * cos(0.2), sin(0.3) * sin(0.2)],
  [-sin(0.3), cos(0.3) * cos(0.2), cos(0.3) * sin(0.2)],
];
const SERIES = [
  [1, [0, 0, 0]],
  [0.9765625, [-1.3, 22.7, -310.25]],
  [0.7, [12.35, -187.4, 95.5]],
  [0.05, [101.77, -63.21, 1200.4]],
];
const cross = ([a, b, c], [d, e, f]) => [
  b * f - c * e,
  c * d - a * f,
  a * e - b * d,
];

/** The transform of a slice of 51 columns and 128 rows at a scale and corner. */
function transformAt({
  corner,
  scale = 0.5,
  directions = AXIAL,
  series: [mm, focalPoint] = SERIES[2],
  mirrored = false,
  turned = false,
  turnBy = 0,
}) {
  const [width, height] = [51, 128];
  const [right, down] = directions;
  const mmPerPixel = mm / scale;
  const xDirection = turned
    ? down
    : right.map((value) => (mirrored ? -value : value));
  const yDirection = turned ? right : down;
  const origin = focalPoint.map(
    (value, axis) =>
      value +
      right[axis] * (corner[0] - CANVAS.width / 2) * mmPerPixel +
      down[axis] * (corner[1] - CANVAS.height / 2) * mmPerPixel +
      ((xDirection[axis] + yDirection[axis]) * mm) / 2
  );
  const up = right.map(
    (value, axis) => value * sin(turnBy) - down[axis] * cos(turnBy)
  );
  const transform = getSliceCanvasTransform(
    { origin, xDirection, yDirection, spacing: [mm, mm], width, height },
    {
      focalPoint,
      parallelScale: (CANVAS.height * mmPerPixel) / 2,
      viewUp: up,
      viewPlaneNormal: cross(down, right),
    },
    CANVAS
  );

  // No negative zeros.
  return transform.map((value) => value + 0);
}

describe('The transform of a slice to the canvas', () => {
  describe.each([
    ['an axial', AXIAL],
    ['a tilted', TILTED],
  ])('of %s series', (_name, directions) => {
    it.each(
      SERIES.flatMap((series) =>
        [
          [0, 0],
          [25, 7],
          [18.5, -3],
          [-4, 2.5],
        ].map((corner) => [series[0], corner, series])
      )
    )(
      'is exact with pixels of %f mm and the corner on a canvas pixel at %j',
      (_mm, corner, series) => {
        const at = { corner, directions, series };

        expect(transformAt(at)).toEqual([0.5, 0, 0, 0.5, ...corner]);
        expect(transformAt({ ...at, scale: 2 })).toEqual([
          2,
          0,
          0,
          2,
          ...corner,
        ]);
        expect(transformAt({ ...at, mirrored: true })).toEqual([
          -0.5,
          0,
          0,
          0.5,
          ...corner,
        ]);
        expect(transformAt({ ...at, turned: true })).toEqual([
          0,
          0.5,
          0.5,
          0,
          ...corner,
        ]);
      }
    );

    it.each([1e-8, -1e-8, 1e-6, 1e-3, 0.3, -0.49])(
      'keeps a corner that is %f pixels beside',
      (beside) => {
        const [, , , , x, y] = transformAt({
          corner: [25 + beside, 7 - beside],
          directions,
        });

        expect(Math.abs(x - 25 - beside)).toBeLessThan(1e-10);
        expect(Math.abs(y - 7 + beside)).toBeLessThan(1e-10);
        expect(x).not.toBe(25);
        expect(y).not.toBe(7);
      }
    );

    it('keeps a small turn of the view', () => {
      const [a, b, c, d] = transformAt({
        corner: [25, 7],
        directions,
        turnBy: 1e-5,
      });

      expect(Math.abs(Math.abs(b) - 0.5e-5)).toBeLessThan(1e-12);
      expect(Math.abs(b + c)).toBeLessThan(1e-12);
      expect(a).toBeCloseTo(0.5, 9);
      expect(d).toBeCloseTo(0.5, 9);
    });
  });
});
