import { createContourFiller } from '../src/workers/fillContour';
import { layerOf } from './layerOracle';

// Contours on planes that no patient axis is perpendicular to: the slices of a
// tilted series, and an oblique view of an ordinary one.
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (v) => v.map((x) => x / Math.hypot(...v));
const orient = (row, column) => {
  const x = unit(row);
  const z = unit(cross(x, column));
  return [...x, ...cross(z, x), ...z];
};
const axial = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const tilts = {
  'a gantry tilt': orient([1, 0, 0], [0, 0.95, 0.3]),
  'a tilt about two axes': orient([0.9, 0.2, 0.3], [-0.1, 0.9, 0.35]),
  'a tilted sagittal': orient([0.1, 1, 0.1], [0.05, 0.1, -1]),
};
const dimensions = [15, 13, 7];
const spacing = [0.6, 1.1, 2.5];
const origin = [-41.3, 12.7, 905.625];
const size = dimensions[0] * dimensions[1] * dimensions[2];

const world =
  (direction) =>
  ([i, j, k]) =>
    origin.map(
      (o, c) =>
        o +
        i * spacing[0] * direction[c] +
        j * spacing[1] * direction[3 + c] +
        k * spacing[2] * direction[6 + c]
    );
const box = ([x0, x1], [y0, y1], place) =>
  [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ].map(place);

async function fillGrid(direction, contours, before = 0) {
  const scalarData = new Uint16Array(size).fill(before);
  const fill = await createContourFiller({
    dimensions,
    spacing,
    origin,
    direction,
    scalarData,
  });
  contours.forEach(([contour, label]) => fill(contour, label));
  const voxels = [];
  scalarData.forEach((value, n) => {
    if (value === before) return;
    const slice = dimensions[0] * dimensions[1];
    const [k, rest] = [Math.floor(n / slice), n % slice];
    voxels.push([
      rest % dimensions[0],
      Math.floor(rest / dimensions[0]),
      k,
      value,
    ]);
  });
  return voxels;
}

describe.each(Object.entries(tilts))('on a series with %s', (_, direction) => {
  const at = world(direction);
  const expected = [];
  for (let j = 2; j <= 9; j++)
    for (let i = 1; i <= 11; i++)
      if (!(i >= 4 && i <= 6 && j >= 5 && j <= 7) && !(i === 9 && j === 3))
        expected.push([i, j, 3, 300]);

  it.each([
    ['exact', (v) => v],
    ['rounded to hundredths', (v) => Number(v.toFixed(2))],
  ])('fills a slice around two holes, %s', async (_name, round) => {
    const place = ([x, y]) => at([x, y, 3]).map(round);
    const contour = {
      polyline: box([0.5, 11.5], [1.5, 9.5], place),
      holesPolyline: [
        box([3.5, 6.5], [4.5, 7.5], place),
        box([8.5, 9.5], [2.5, 3.5], place),
      ],
    };
    expect(await fillGrid(direction, [[contour, 300]], 42)).toEqual(expected);
  });

  it('gives a ring through voxel centres the same voxels, rounded or not', async () => {
    const ring = (round) => ({
      polyline: box([2, 9], [3, 8], ([x, y]) => at([x, y, 5]).map(round)),
    });
    const exact = await fillGrid(direction, [[ring((v) => v), 1]]);
    expect(exact.length).toBeGreaterThan(30);
    expect(
      await fillGrid(direction, [[ring((v) => Number(v.toFixed(2))), 1]])
    ).toEqual(exact);
  });

  it('leaves the grid alone outside its slices and its image', async () => {
    const place =
      (k) =>
      ([x, y]) =>
        at([x, y, k]);
    // Across the slices, one voxel beside the image.
    const beside =
      (i) =>
      ([y, z]) =>
        at([i, y, z]);
    expect(
      await fillGrid(direction, [
        [{ polyline: box([2, 9], [1, 5], beside(-1)) }, 6],
        [{ polyline: box([2, 9], [1, 5], beside(15)) }, 7],
        [{ polyline: box([1, 8], [1, 8], place(-1)) }, 1],
        [{ polyline: box([1, 8], [1, 8], place(7)) }, 2],
        [{ polyline: box([20, 28], [1, 8], place(3)) }, 3],
        // Lines have no inside.
        [{ polyline: [at([1, 1, 2]), at([5, 6, 2])] }, 4],
        [{ polyline: [at([1, 1, 2]), at([5, 6, 2]), at([9, 11, 2])] }, 5],
      ])
    ).toEqual([]);
  });
});

it('fills the voxels that an oblique view of an axial series goes through', async () => {
  const at = world(axial);
  // The plane k = 1.01 + i / 4 + j / 11, which crosses the slices.
  const depth = (i, j) => 1.01 + i / 4 + j / 11;
  const place = ([x, y]) => at([x, y, depth(x, y)]);
  const contour = {
    polyline: box([0.5, 12.5], [1.5, 10.5], place),
    holesPolyline: [box([3.5, 6.5], [4.5, 7.5], place)],
  };
  const normal = cross(
    ...[1, 3].map((n) =>
      contour.polyline[n].map((v, c) => v - contour.polyline[0][c])
    )
  );
  const grid = { dimensions, spacing, origin, direction: axial };
  const { voxels, close } = layerOf(grid, contour, normal, 1e-6);
  expect(close).toEqual([]);
  const filled = await fillGrid(axial, [[contour, 7]]);
  expect(
    filled.map(([i, j, k]) => i + dimensions[0] * (j + dimensions[1] * k))
  ).toEqual(voxels);
  // One layer across several slices.
  expect(new Set(filled.map(([, , k]) => k)).size).toBeGreaterThan(3);
});
