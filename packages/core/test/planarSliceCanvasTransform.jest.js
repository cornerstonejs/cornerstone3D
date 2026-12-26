import { describe, expect, it } from '@jest/globals';
import { worldToCanvasPlanarViewState } from '../src/RenderingEngine/Viewports/Planar/planarAdapterCoordinateTransforms';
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

const float32 = (vector) => vector.map(Math.fround);
/** Without negative zeros. */
const plain = (transform) => transform.map((value) => value + 0);

/** A slice of 51 columns and 128 rows at a scale and corner, and its camera. */
function viewAt({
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
  const viewUp = right.map(
    (value, axis) => value * sin(turnBy) - down[axis] * cos(turnBy)
  );

  return {
    slice: { origin, xDirection, yDirection, spacing: [mm, mm], width, height },
    camera: {
      focalPoint,
      parallelScale: (CANVAS.height * mmPerPixel) / 2,
      viewUp,
      viewPlaneNormal: cross(down, right),
    },
  };
}

const transformAt = (view) => {
  const { slice, camera } = viewAt(view);

  return plain(getSliceCanvasTransform(slice, camera, CANVAS));
};

/** The place with its rounding, from the points where the tools find voxels. */
function placeOfTools({ slice, camera }) {
  const { origin, xDirection, yDirection, spacing, width, height } = slice;
  const [first, lastColumn, lastRow] = [
    [0, 0],
    [width, 0],
    [0, height],
  ].map(([column, row]) =>
    worldToCanvasPlanarViewState({
      camera,
      canvasWidth: CANVAS.width,
      canvasHeight: CANVAS.height,
      worldPos: origin.map(
        (value, axis) =>
          value +
          xDirection[axis] * spacing[0] * column +
          yDirection[axis] * spacing[1] * row
      ),
    })
  );
  const [a, b] = [0, 1].map((axis) => (lastColumn[axis] - first[axis]) / width);
  const [c, d] = [0, 1].map((axis) => (lastRow[axis] - first[axis]) / height);

  return plain([a, b, c, d, first[0] - (a + c) / 2, first[1] - (b + d) / 2]);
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
          [-4.25, 2.5],
        ].map((corner) => [series[0], corner, series])
      )
    )(
      'is exact with pixels of %f mm and the corner on a quarter of a canvas pixel at %j',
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

    // Safari draws a slice that is exactly along the canvas in a coarser way,
    // which is wrong at these places. So no bit of the place may change here.
    it.each([
      ['1e-8 pixels beside', { corner: [25 + 1e-8, 7 - 1e-8] }],
      ['a millionth of a pixel beside', { corner: [25 + 1e-6, 7 - 1e-6] }],
      ['a thousandth of a pixel beside', { corner: [25.001, 7.001] }],
      ['at a real fraction', { corner: [3.3, 1.7] }],
      ['at a fraction in one direction', { corner: [3.3, 2] }],
      ['at a quarter of its size', { corner: [25, 7], scale: 0.25 }],
      ['at a third of its size', { corner: [25, 7], scale: 1 / 3 }],
      ['turned by 1e-5', { corner: [25, 7], turnBy: 1e-5 }],
    ])('keeps the place of the tools %s', (_place, place) => {
      SERIES.forEach((series) => {
        const { slice, camera } = viewAt({ ...place, directions, series });

        expect(plain(getSliceCanvasTransform(slice, camera, CANVAS))).toEqual(
          placeOfTools({ slice, camera })
        );
      });
    });
  });

  it('keeps the place of the images of a tilted series, whose directions have 32 bits', () => {
    const { slice, camera } = viewAt({
      corner: [25, 7],
      directions: TILTED.map(float32),
    });

    camera.viewUp = float32(camera.viewUp);
    camera.viewPlaneNormal = float32(camera.viewPlaneNormal);
    expect(plain(getSliceCanvasTransform(slice, camera, CANVAS))).toEqual(
      placeOfTools({ slice, camera })
    );
  });

  it('takes the camera before its rounding only for an exact place', () => {
    const onPixel = viewAt({ corner: [25, 7] });
    const beside = viewAt({ corner: [3.3, 1.7] });
    const [place, placeBeside] = [onPixel, beside].map(({ slice, camera }) => {
      const rounded = {
        ...camera,
        focalPoint: camera.focalPoint.map((value) => value + 2e-6),
      };

      return [
        plain(getSliceCanvasTransform(slice, rounded, CANVAS, camera)),
        placeOfTools({ slice, camera: rounded }),
      ];
    });

    expect(place[0]).toEqual([0.5, 0, 0, 0.5, 25, 7]);
    expect(place[1]).not.toEqual(place[0]);
    expect(placeBeside[0]).toEqual(placeBeside[1]);
  });
});
