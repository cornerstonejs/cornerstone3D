import { createContourFiller } from '../src/workers/fillContour';
import {
  areaOf,
  centreOf,
  differences,
  layerOf,
  lookAt,
  thicknessOf,
  volumeOfVoxel,
  voxelAt,
} from './layerOracle';

// Contours on grids that do not lie along the patient axes: tilted, rotated
// within the slice, sheared by a gantry, mirrored, and with uneven voxels. The
// expected masks come from the geometry in patient coordinates (layerOracle).
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
/** Turns a point or direction about a patient axis. */
const turn = (axis, degrees) => (p) => {
  const [c, s] = [Math.cos, Math.sin].map((f) => f((degrees * Math.PI) / 180));
  const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
  const result = [...p];
  result[u] = c * p[u] - s * p[v];
  result[v] = s * p[u] + c * p[v];
  return result;
};
const base = {
  axial: [
    [1, 0, 0],
    [0, 1, 0],
  ],
  sagittal: [
    [0, 1, 0],
    [0, 0, -1],
  ],
  coronal: [
    [1, 0, 0],
    [0, 0, -1],
  ],
};
/** The direction of a series, turned by each of the given turns. */
const direct = (series, ...turns) => {
  const [row, column] = base[series].map((p) =>
    turns.reduce((q, [axis, degrees]) => turn(axis, degrees)(q), p)
  );
  return [...row, ...column, ...cross(row, column)];
};
/** Slices that move along the table, not along their normal. */
const shear = (direction, degrees) => {
  const s = Math.tan((degrees * Math.PI) / 180);
  const k = [0, 1, 2].map((c) => direction[6 + c] + s * direction[3 + c]);
  return [...direction.slice(0, 6), ...k.map((v) => v / Math.hypot(...k))];
};
const mirror = (direction) => [
  ...direction.slice(0, 6),
  ...direction.slice(6).map((v) => -v),
];

const directions = {
  'tilted by half a degree': direct('axial', [0, 0.5]),
  'tilted by 3 degrees': direct('axial', [1, 3]),
  'tilted by 20 degrees': direct('axial', [0, 20]),
  'tilted by 44 degrees': direct('axial', [1, 44]),
  'tilted by 60 degrees': direct('axial', [0, 60]),
  'turned within the slice': direct('axial', [2, 18]),
  'turned about every axis': direct('axial', [0, 17], [1, -23], [2, 41]),
  'a tilted sagittal series': direct('sagittal', [2, 12], [1, 7]),
  'a tilted coronal series': direct('coronal', [0, -9], [2, 5]),
  'a gantry tilt': shear(direct('axial', [0, 15]), 15),
  'turned far about every axis': direct('axial', [0, 50], [1, 40], [2, -50]),
  'mirrored slices': mirror(direct('axial', [0, 11], [2, 9])),
};
const spacings = {
  'cubic voxels': [1, 1, 1],
  'thick slices': [0.6, 0.6, 4],
  'three spacings': [0.7, 1.3, 2.1],
  'thin slices': [1.9, 1.4, 0.5],
};
const planes = { sagittal: 0, coronal: 1, axial: 2 };

/** A grid of about 27 mm around a point far from the patient's origin. */
const middle = [-41.3, 112.7, -905.625];
function makeGrid(direction, spacing, reach = 27) {
  const dimensions = spacing.map((s) => Math.ceil(reach / s));
  const grid = { dimensions, spacing, direction, origin: [0, 0, 0] };
  const centre = centreOf(
    grid,
    dimensions.map((n) => (n - 1) / 2)
  );
  grid.origin = middle.map((v, c) => v - centre[c]);
  return grid;
}

/** An irregular outline with two holes, on a plane across one patient axis. */
function drawOn(axis, depth, size = 1) {
  const place = ([x, y]) => {
    const p = [...middle];
    p[axis] += depth;
    p[(axis + 1) % 3] += x * size;
    p[(axis + 2) % 3] += y * size;
    return p;
  };
  const ring = (count, radius, [x, y], wave = 0) =>
    Array.from({ length: count }, (_, i) => {
      const angle = (2 * Math.PI * i) / count + 0.123;
      const r = radius * (1 + wave * Math.sin(3 * angle));
      return place([x + r * Math.cos(angle), y + r * Math.sin(angle)]);
    });
  return {
    polyline: ring(41, 9.03, [0.41, -0.27], 0.2),
    holesPolyline: [ring(19, 2.31, [-3.17, 0.83]), ring(4, 1.93, [4.23, 1.31])],
  };
}
const across = (axis) => [0, 1, 2].map((c) => Number(c === axis));

async function fill(grid, ...contours) {
  const [nx, ny, nz] = grid.dimensions;
  const scalarData = new Uint8Array(nx * ny * nz);
  const fillContour = await createContourFiller({ ...grid, scalarData });
  contours.forEach((contour, i) => fillContour(contour, i + 1));
  return scalarData;
}
const offsetsOf = (pixels, label) =>
  Array.from(pixels.keys()).filter((n) =>
    label ? pixels[n] === label : pixels[n]
  );

describe.each(Object.entries(directions))('a grid %s', (_, direction) => {
  describe.each(Object.entries(spacings))('with %s', (_name, spacing) => {
    const grid = makeGrid(direction, spacing);

    it.each(Object.entries(planes))(
      'has one layer of voxels on a contour of a %s plane',
      async (_plane, axis) => {
        const contour = drawOn(axis, 0.317);
        const normal = across(axis);
        const pixels = await fill(grid, contour);
        const filled = offsetsOf(pixels);
        const layer = layerOf(grid, contour, normal);
        expect(layer.close.length).toBeLessThan(layer.voxels.length / 5);
        expect(differences(filled, layer)).toEqual([]);

        // A view of the plane shows the whole region: each point of it that is
        // not at the edge lies in a voxel of the mask.
        const rim = Math.hypot(...spacing) / 2;
        const locate = lookAt(contour, normal);
        const missing = [];
        let points = 0;
        for (let x = -11; x < 11; x += 0.73)
          for (let y = -11; y < 11; y += 0.73) {
            const point = [...contour.polyline[0]];
            point[(axis + 1) % 3] = middle[(axis + 1) % 3] + x;
            point[(axis + 2) % 3] = middle[(axis + 2) % 3] + y;
            const { isInside, distance } = locate(point);
            if (distance < rim) continue;
            points++;
            if (Boolean(pixels[voxelAt(grid, point)]) !== isInside)
              missing.push([x, y]);
          }
        expect(points).toBeGreaterThan(250);
        expect(missing).toEqual([]);

        // It is one voxel thick over the area that was drawn, without the
        // holes. The rim is as coarse as the voxels, which are up to 4 mm wide.
        const [area, ...holes] = [
          contour.polyline,
          ...contour.holesPolyline,
        ].map((ring) => areaOf(ring, normal));
        const expected =
          (area - holes[0] - holes[1]) * thicknessOf(grid, normal);
        const share = (filled.length * volumeOfVoxel(grid)) / expected;
        expect(share).toBeGreaterThan(0.75);
        expect(share).toBeLessThan(1.3);
      }
    );
  });
});

describe('contours on several planes', () => {
  it.each([
    ['tilted by 20 degrees', [1, 1, 1]],
    ['tilted by 20 degrees', [0.7, 1.3, 2.1]],
    ['turned about every axis', [0.6, 0.6, 4]],
    ['turned within the slice', [1, 1, 1]],
    ['a gantry tilt', [1, 1, 1.5]],
  ])(
    'one voxel apart fill a volume once, on a grid %s',
    async (name, spacing) => {
      const grid = makeGrid(directions[name], spacing);
      for (const axis of [0, 1, 2]) {
        const normal = across(axis);
        // As far apart as the slices of a view of this plane.
        const step = thicknessOf(grid, normal);
        const count = 2 * Math.floor(8 / step) + 1;
        const ring = drawOn(axis, 0).polyline;
        const stack = Array.from({ length: count }, (_, i) => ({
          polyline: ring.map((p) => {
            const q = [...p];
            q[axis] += 0.317 + (i - (count - 1) / 2) * step;
            return q;
          }),
        }));
        const times = new Uint8Array(grid.dimensions.reduce((a, b) => a * b));
        for (const contour of stack)
          for (const n of offsetsOf(await fill(grid, contour))) times[n]++;
        expect(Math.max(...times)).toBe(1);

        // No voxel between the outer planes that lies over the ring is left out.
        const locate = lookAt({ polyline: ring }, normal);
        let holes = 0;
        const [nx, ny, nz] = grid.dimensions;
        for (let k = 0; k < nz; k++)
          for (let j = 0; j < ny; j++)
            for (let i = 0; i < nx; i++) {
              const point = centreOf(grid, [i, j, k]);
              const depth = Math.abs(point[axis] - middle[axis] - 0.317);
              if (depth > ((count - 1) / 2) * step) continue;
              const { isInside } = locate(point);
              if (isInside && !times[i + nx * (j + ny * k)]) holes++;
            }
        expect(holes).toBe(0);
      }
    }
  );

  it('keep what they do not cover, and the later contour wins', async () => {
    const grid = makeGrid(directions['tilted by 20 degrees'], [0.7, 1.3, 2.1]);
    const [first, second] = [drawOn(2, 0.317), drawOn(1, -1.713)];
    const pixels = await fill(grid, first, second);
    const [a, b] = [first, second].map((contour) => fill(grid, contour));
    const both = (await a).map((value, n) => value && 1);
    (await b).forEach((value, n) => value && (both[n] = 2));
    expect(pixels).toEqual(both);
    expect(offsetsOf(pixels, 1).length).toBeLessThan(offsetsOf(await a).length);
  });

  it('are the same wherever and in whichever direction the drawing starts', async () => {
    // On these planes whole rows of voxels only touch the layer.
    const grid = makeGrid(direct('axial', [0, 45]), [1, 1, 1]);
    const touched = centreOf(grid, [13, 13, 13]);
    for (const axis of [1, 2]) {
      const { polyline } = drawOn(axis, touched[axis] - middle[axis]);
      const pixels = await fill(grid, { polyline });
      expect(offsetsOf(pixels).length).toBeGreaterThan(100);
      for (let start = 0; start < polyline.length; start += 5) {
        const ring = [...polyline.slice(start), ...polyline.slice(0, start)];
        for (const drawn of [ring, ring.toReversed()])
          expect(await fill(grid, { polyline: drawn })).toEqual(pixels);
      }
    }
  });
});

describe('a contour on a plane of the grid', () => {
  const place = (grid, axis, depth, [x, y]) => {
    const at = grid.dimensions.map((n) => (n - 1) / 2);
    at[axis] = depth;
    at[(axis + 1) % 3] += x / grid.spacing[(axis + 1) % 3];
    at[(axis + 2) % 3] += y / grid.spacing[(axis + 2) % 3];
    return centreOf(grid, at);
  };
  const ring = [
    [-8.13, -5.27],
    [2.31, -7.91],
    [9.17, 3.33],
    [1.43, 8.77],
    [-6.61, 6.19],
  ];
  const hole = [
    [-2.17, -1.93],
    [3.37, -0.87],
    [0.59, 4.41],
  ];
  const drawAt = (grid, axis, depth) => ({
    polyline: ring.map((p) => place(grid, axis, depth, p)),
    holesPolyline: [hole.map((p) => place(grid, axis, depth, p))],
  });
  const normalOf = ({ direction }, axis) =>
    cross(
      ...[1, 2].map((n) => {
        const d = 3 * ((axis + n) % 3);
        return direction.slice(d, d + 3);
      })
    );

  it.each(Object.entries(directions))(
    'covers that plane, on a grid %s',
    async (_, direction) => {
      const grid = makeGrid(direction, [0.7, 1.3, 2.1]);
      for (const axis of [0, 1, 2])
        for (const depth of [4, 5.3, 6.8]) {
          const contour = drawAt(grid, axis, depth);
          const layer = layerOf(grid, contour, normalOf(grid, axis));
          expect(layer.voxels.length).toBeGreaterThan(30);
          const filled = offsetsOf(await fill(grid, contour));
          expect(differences(filled, layer)).toEqual([]);
        }
    }
  );

  it('halfway between two planes covers the one with the higher index', async () => {
    const grid = makeGrid(directions['turned within the slice'], [0.7, 1.3, 2]);
    const [nx, ny] = grid.dimensions;
    for (let k = 2; k < 9; k++) {
      const contour = drawAt(grid, 2, k + 0.5);
      // Hundredths of a millimetre, which can be on either side of the middle.
      const polyline = contour.polyline.map((p) =>
        p.map((v) => Number(v.toFixed(2)))
      );
      const filled = offsetsOf(await fill(grid, { polyline }));
      expect(new Set(filled.map((n) => Math.floor(n / (nx * ny))))).toEqual(
        new Set([k + 1])
      );
    }
  });
});

it('leaves out holes that overlap, leave the contour or enclose nothing', async () => {
  const grid = makeGrid(directions['tilted by 20 degrees'], [0.7, 0.7, 2.1]);
  const { polyline, holesPolyline } = drawOn(2, 0.317);
  const move = (points, x, y, scale) => {
    const [a, b] = [0, 1].map(
      (c) => points.reduce((sum, p) => sum + p[c], 0) / points.length
    );
    return points.map((p) => [
      a + x + (p[0] - a) * scale,
      b + y + (p[1] - b) * scale,
      p[2],
    ]);
  };
  const [round, other] = holesPolyline;
  const holes = [
    round,
    move(round, 1.73, 0.91, 0.9),
    move(round, -5.37, 0.23, 1.6),
    other,
    move(other, 0.11, 0.07, 0.4),
  ];
  const whole = offsetsOf(await fill(grid, { polyline }));
  const filled = offsetsOf(
    await fill(grid, {
      polyline,
      holesPolyline: [...holes, [], [middle], [middle, polyline[3]]],
    })
  );
  const layer = layerOf(grid, { polyline, holesPolyline: holes }, across(2));
  expect(differences(filled, layer)).toEqual([]);
  expect(filled.length).toBeLessThan(whole.length * 0.85);
});

describe('a contour that the grid does not hold', () => {
  const grid = makeGrid(directions['turned about every axis'], [0.7, 1.3, 2.1]);

  it('covers the part inside, and wraps around no border', async () => {
    for (const axis of [0, 1, 2]) {
      const contour = drawOn(axis, 9.713, 2.2);
      const filled = offsetsOf(await fill(grid, contour));
      const layer = layerOf(grid, contour, across(axis));
      expect(layer.voxels.length).toBeGreaterThan(20);
      expect(differences(filled, layer)).toEqual([]);
    }
  });

  it('covers nothing beside, above or below it', async () => {
    const away = (shift) => {
      const move = (ring) => ring.map((p) => p.map((v, c) => v + shift[c]));
      const { polyline, holesPolyline } = drawOn(2, 0.317);
      return {
        polyline: move(polyline),
        holesPolyline: holesPolyline.map(move),
      };
    };
    const pixels = await fill(
      grid,
      ...[60, -60].flatMap((far) => [
        away([far, 0, 0]),
        away([0, far, 0]),
        away([0, 0, far]),
      ])
    );
    expect(offsetsOf(pixels)).toEqual([]);
  });

  it('covers nothing with a line, a point or a ring without width', async () => {
    const [a, b] = [middle, middle.map((v, c) => v + [5, 3, 0][c])];
    const between = a.map((v, c) => (v + b[c]) / 2);
    const pixels = await fill(
      grid,
      { polyline: [] },
      { polyline: [a] },
      { polyline: [a, b] },
      { polyline: [a, between, b] },
      { polyline: [a, b, between, a] },
      { polyline: [a, a, a, a] }
    );
    expect(offsetsOf(pixels)).toEqual([]);
  });
});

it('fills a ring that crosses itself, though its signed areas cancel', async () => {
  const grid = makeGrid(directions['tilted by 20 degrees'], [1, 1, 1]);
  const place = ([x, y]) => [middle[0] + x, middle[1] + y, middle[2] + 0.317];
  const bowTie = {
    polyline: [
      [-7.13, -5.21],
      [7.13, 5.21],
      [7.13, -5.21],
      [-7.13, 5.21],
    ].map(place),
  };
  const filled = offsetsOf(await fill(grid, bowTie));
  expect(differences(filled, layerOf(grid, bowTie, [0, 0, 1]))).toEqual([]);
  expect(filled.length).toBeGreaterThan(50);
});

describe('from a straight grid to a tilted one', () => {
  const make = (direction) => ({
    dimensions: [16, 14, 6],
    spacing: [1, 2, 4],
    origin: [8, -16, 32],
    direction,
  });
  const draw = (grid, shift, digits) => ({
    polyline: [
      [2, 3],
      [9, 3],
      [9, 8],
      [2, 8],
    ].map(([i, j]) =>
      centreOf(grid, [i + shift, j + shift, 2]).map((v) =>
        Number(v.toFixed(digits))
      )
    ),
  });

  it.each([
    ['axial', [1, 0, 0, 0, 1, 0, 0, 0, 1]],
    ['feet first', [1, 0, 0, 0, -1, 0, 0, 0, -1]],
    ['mirrored', [-1, 0, 0, 0, 1, 0, 0, 0, 1]],
    ['sagittal', [0, 1, 0, 0, 0, -1, -1, 0, 0]],
    ['coronal', [1, 0, 0, 0, 0, -1, 0, 1, 0]],
  ])('a contour on a slice keeps its voxels, %s', async (_, direction) => {
    const straight = make(direction);
    for (const degrees of [1e-15, 1e-9, 1e-7, 1e-4, 0.01, 1, 12]) {
      const grid = make(
        [0, 3, 6].flatMap((n) =>
          turn(0, degrees)(turn(1, degrees / 2)(direction.slice(n, n + 3)))
        )
      );
      // Between voxels, and through their centres in hundredths of a millimetre
      // as 5.x traced a mask.
      for (const [shift, digits] of [
        [0.3, 9],
        [0, 2],
      ]) {
        const expected = await fill(straight, draw(straight, shift, digits));
        expect(offsetsOf(expected)).toHaveLength(35);
        expect(await fill(grid, draw(grid, shift, digits))).toEqual(expected);
      }
    }
  });
});
