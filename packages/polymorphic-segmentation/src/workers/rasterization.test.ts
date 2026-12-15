import { utilities, type Types } from '@cornerstonejs/core';
import { utilities as tools } from '@cornerstonejs/tools';
import { createContourFiller } from './fillContour';
import { mergeLabelmaps } from './mergeLabelmaps';
import { createGrid } from './grid';

const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const angle = 0.31;
const c = Math.cos(angle),
  s = Math.sin(angle);
const grids = [
  {
    name: 'identity',
    direction: identity,
    origin: [0, 0, 0],
    spacing: [1, 1, 1],
  },
  {
    name: 'fractional',
    direction: identity,
    origin: [-1.3, -2.5, -0.1],
    spacing: [0.7, 1.1, 0.8],
  },
  {
    name: 'flipped',
    direction: [-1, 0, 0, 0, 1, 0, 0, 0, -1],
    origin: [10, 0, 8],
    spacing: [1, 1, 1],
  },
  {
    name: 'permuted',
    direction: [0, 1, 0, 0, 0, 1, 1, 0, 0],
    origin: [0, 0, 0],
    spacing: [0.7, 1, 1.2],
  },
  {
    name: 'rotated',
    direction: [c, s, 0, -s, c, 0, 0, 0, 1],
    origin: [1, -1, 0],
    spacing: [1, 1, 1],
  },
];
const dimensions: Types.Point3 = [13, 12, 10];
const length = dimensions[0] * dimensions[1] * dimensions[2];

// Independent oracle for the original worker's VoxelManager + containsPoint
// path. Keep the same rounded world bounds, closure test and LPS coordinates.
function originalFill(grid, { polyline, holesPolyline }, label) {
  const imageData = createGrid(grid);
  const manager = utilities.VoxelManager.createScalarVolumeVoxelManager(grid);
  const bounds = tools.boundingBox.getBoundingBoxAroundShapeWorld(polyline);
  const min = utilities.transformWorldToIndex(
    imageData,
    bounds.map((v) => v[0]) as Types.Point3
  );
  const max = utilities.transformWorldToIndex(
    imageData,
    bounds.map((v) => v[1]) as Types.Point3
  );
  const { containsPoint, projectTo2D } = tools.math.polyline;
  const { projectedPolyline, sharedDimensionIndex: normal } =
    projectTo2D(polyline);
  const holes = holesPolyline?.map(
    (hole) => projectTo2D(hole).projectedPolyline
  );
  manager.forEach(({ pointIJK }) => manager.setAtIJKPoint(pointIJK, label), {
    imageData,
    boundsIJK: min.map((v, i) => [v, max[i]]) as Types.BoundsIJK,
    isInObject: (p) =>
      containsPoint(
        projectedPolyline,
        [p[(normal + 1) % 3], p[(normal + 2) % 3]],
        { holes }
      ),
  });
}

describe.each(grids)('voxel comparison on $name grid', (grid) => {
  it.each([0, 1, 2])(
    'keeps edges, holes and existing labels on plane %i',
    async (normal) => {
      const expected = new Uint16Array(length).fill(42);
      const actual = expected.slice();
      const fill = await createContourFiller({
        ...grid,
        dimensions,
        scalarData: actual,
      });
      const ring = (points: number[][]) =>
        points.map(([x, y]) => {
          const p: Types.Point3 = [3, 3, 3];
          p[(normal + 1) % 3] = x;
          p[(normal + 2) % 3] = y;
          return p;
        });
      const contours = [
        {
          polyline: ring([
            [-2, 0],
            [10, 0],
            [10, 10],
            [-2, 10],
            [-2, 0],
          ]),
          holesPolyline: [
            ring([
              [1, 1],
              [6, 1],
              [6, 5],
              [1, 5],
            ]),
            ring([
              [3, 4],
              [7, 4],
              [7, 8],
              [3, 8],
            ]),
          ],
        },
        {
          polyline: ring([
            [3, 1],
            [6, 9],
            [8, 6],
            [8, 6],
            [7, 4],
            [12, 2],
            [3.0001, 1.0001],
          ]),
        },
        {
          polyline: ring([
            [5, 9],
            [8, 1],
            [6, 4],
            [3, 2],
            [3, 7],
            [1, 8],
          ]),
        },
        {
          polyline: ring([
            [1, 3],
            [9, 8],
            [2, 8],
            [8, 3],
          ]),
        },
      ];
      for (const [i, contour] of contours.entries()) {
        originalFill(
          { ...grid, dimensions, scalarData: expected },
          contour,
          260 + i
        );
        fill(contour, 260 + i);
        expect(actual).toEqual(expected);
      }
      expect(actual.some((v) => v !== 42)).toBe(true);
    }
  );

  it('tests the continuous extent before rounding and retains first-label precedence', () => {
    const source = (segmentIndex, direction, dx) => ({
      segmentIndex,
      data: Uint8Array.from({ length }, (_, i) => (i % 7 ? 1 : 0)),
      dimensions: new Int32Array(dimensions),
      direction: new Float32Array(direction),
      origin: new Float32Array([dx, 0.5, 0.25]),
      spacing: new Float32Array([1.1, 0.9, 0.8]),
    });
    const sources = [
      source(5, identity, 1.5),
      source(9, identity, -0.5),
      source(2, grids[4].direction, -1),
    ];
    const expected = originalMerge({ ...grid, dimensions }, sources);
    const actual = mergeLabelmaps(
      { ...grid, dimensions },
      sources,
      (source) => source
    );
    expect(actual).toEqual(expected);
    expect(actual.includes(5)).toBe(true);
  });
});

function originalMerge(grid, sources) {
  const { dimensions } = grid;
  const volumes = sources.map(createGrid);
  const expected = new Uint8Array(
    dimensions[0] * dimensions[1] * dimensions[2]
  );
  const target = createGrid(grid);
  const manager = utilities.VoxelManager.createScalarVolumeVoxelManager({
    dimensions,
    scalarData: expected,
  });
  manager.forEach(
    ({ pointIJK, pointLPS }) => {
      for (let n = 0; n < sources.length; n++) {
        const index = volumes[n].worldToIndex(pointLPS);
        const { dimensions } = sources[n];
        if (index.some((v, d) => v < 0 || v > dimensions[d] - 1)) continue;
        const [x, y, z] = index.map(Math.round);
        if (sources[n].data[x + dimensions[0] * (y + dimensions[1] * z)]) {
          manager.setAtIJKPoint(pointIJK, sources[n].segmentIndex);
          break;
        }
      }
    },
    { imageData: target }
  );

  return expected;
}

it('clips tiles across all three axes of an oblique destination', () => {
  const grid = {
    dimensions: [37, 33, 25],
    origin: [3, -8, -6],
    spacing: [1, 0.8, 1.1],
    direction: [c * c, c * s, s, -s, c, 0, -c * s, -s * s, c],
  };
  const sources = [3, 9].map((segmentIndex) => ({
    segmentIndex,
    dimensions: new Int32Array([9, 18, 11]),
    direction: new Float32Array(identity),
    origin: new Float32Array([segmentIndex, 6, 5]),
    spacing: new Float32Array([1.3, 0.75, 0.85]),
    data: Uint8Array.from({ length: 9 * 18 * 11 }, (_, i) => i % 2),
  }));
  const expected = originalMerge(grid, sources);
  const actual = mergeLabelmaps(grid, sources, (source) => source);
  expect(actual.includes(3)).toBe(true);
  expect(actual.includes(9)).toBe(true);
  expect(actual).toEqual(expected);
});

it('matches point tests across bands, holes and clipped oblique bounds', async () => {
  const grid = {
    dimensions: [59, 56, 16],
    origin: [15, -10, -5],
    spacing: [1, 1, 1],
    direction: [c * c, c * s, s, -s, c, 0, -c * s, -s * s, c],
  };
  const ring = (n: number, r: number) =>
    Array.from({ length: n }, (_, i) => {
      const theta = (2 * Math.PI * i) / n;
      const radius = r * (1 + (i % 2) * 0.1);
      return [
        26 + radius * Math.cos(theta),
        21 + radius * Math.sin(theta),
        7,
      ] as Types.Point3;
    });
  const contour = { polyline: ring(437, 25), holesPolyline: [ring(233, 9)] };
  const expected = new Uint16Array(59 * 56 * 16).fill(13);
  const actual = expected.slice();
  originalFill({ ...grid, scalarData: expected }, contour, 377);
  const fill = await createContourFiller({ ...grid, scalarData: actual });
  fill(contour, 377);
  expect(actual.some((value) => value === 377)).toBe(true);
  expect(actual).toEqual(expected);
});
