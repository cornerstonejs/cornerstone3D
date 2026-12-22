import * as comlink from 'comlink';
import '../src/workers/computeWorker';
import contourFinder from '../src/utilities/contours/contourFinder';
import { processContourHoles } from '../src/utilities/contours/detectContourHoles';
import { getDeduplicatedVTKPolyDataPoints } from '../src/utilities/contours/getDeduplicatedVTKPolyDataPoints';
import { decimalString } from '../src/utilities/contours/rtContour';

jest.mock('comlink', () => ({ expose: jest.fn() }));

const [[worker]] = comlink.expose.mock.calls;
const axial = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const pixels = (rows) =>
  Uint8Array.from(rows.flatMap((row) => [...row].map(Number)));
const plane = (rows) => ({
  dimensions: [rows[0].length, rows.length, 1],
  scalarData: pixels(rows),
  origin: [0, 0, 0],
  spacing: [1, 1, 1],
  direction: axial,
});
const trace = (rows, indices = [1]) =>
  worker.generateContourSetsFromLabelmapImages({
    planes: [plane(rows)],
    indices,
  });

describe('contourFinder', () => {
  it('follows an outline that is longer than the call stack', () => {
    const count = 50000;
    const lines = Array.from({ length: count }, (_, a) => ({
      a,
      b: (a + 1) % count,
    }));
    const [contour, ...others] = contourFinder.findContours(lines);
    expect(others).toEqual([]);
    expect(contour.type).toBe('CLOSED_PLANAR');
    expect(contour.contourPoints).toHaveLength(count + 1);
  });

  it('separates more outlines than the call stack has room for', () => {
    const lines = Array.from({ length: 20000 }, (_, i) => [
      { a: 3 * i, b: 3 * i + 1 },
      { a: 3 * i + 1, b: 3 * i + 2 },
      { a: 3 * i + 2, b: 3 * i },
    ]).flat();
    const contours = contourFinder.findContours(lines);
    expect(contours).toHaveLength(20000);
    expect(contours.every((c) => c.type === 'CLOSED_PLANAR')).toBe(true);
  });

  it('keeps an open line open and does not consume its input', () => {
    const lines = [
      { a: 1, b: 2 },
      { a: 5, b: 6 },
      { a: 2, b: 3 },
      { a: 6, b: 5 },
    ];
    expect(contourFinder.findContours(lines)).toEqual([
      { type: 'CLOSED_PLANAR', contourPoints: [5, 6, 5] },
      { type: 'OPEN_PLANAR', contourPoints: [1, 2, 3] },
    ]);
    expect(lines).toHaveLength(4);
    expect(contourFinder.findContours([])).toEqual([]);
  });
});

it('merges equal points of a line set, whatever the sign of a zero', () => {
  const points = [
    [0, 0, 1],
    [1, 0, 1],
    [1, 0, 1],
    [-0, 0, 1],
  ];
  const cells = [
    [0, 1],
    [2, 3],
  ];
  const reduced = getDeduplicatedVTKPolyDataPoints({
    getPoints: () => ({
      getNumberOfPoints: () => points.length,
      getPoint: (i) => points[i],
    }),
    getLines: () => ({
      getNumberOfCells: () => cells.length,
      getCell: (offset) => cells[offset / 3],
    }),
  });
  expect(reduced.points).toHaveLength(2);
  expect(reduced.lines).toEqual([
    { a: 0, b: 1 },
    { a: 1, b: 0 },
  ]);
});

describe('processContourHoles', () => {
  const ring = (min, max) => [
    [min, min],
    [max, min],
    [max, max],
    [min, max],
  ];
  const place = {
    axial: ([u, v]) => [u, v, 7],
    sagittal: ([u, v]) => [7, u, v],
    coronal: ([u, v]) => [u, 7, v],
    oblique: ([u, v]) => [u * 0.8, v, u * 0.6],
  };
  const slice = (rings, to) => ({
    points: rings.flat().map(to),
    contours: rings.map((_, i) => ({
      type: 'CLOSED_PLANAR',
      contourPoints: [0, 1, 2, 3, 0].map((p) => 4 * i + p),
    })),
  });

  it.each(Object.entries(place))(
    'marks every ring of a nested set once on a slice that is %s',
    (_, to) => {
      const rings = [ring(0, 10), ring(2, 8), ring(4, 6), ring(20, 22)];
      const { contours, points } = slice(rings, to);
      const marked = processContourHoles(contours, points);
      expect(marked).toHaveLength(4);
      expect(new Set(marked).size).toBe(4);
      expect(contours.map((c) => c.type)).toEqual([
        'CLOSEDPLANAR_XOR',
        'CLOSEDPLANAR_XOR',
        'CLOSEDPLANAR_XOR',
        'CLOSED_PLANAR',
      ]);
    }
  );

  it('leaves open lines alone', () => {
    const { contours, points } = slice([ring(0, 10), ring(2, 8)], place.axial);
    contours[1].type = 'OPEN_PLANAR';
    expect(
      processContourHoles(contours, points)
        .map((c) => c.type)
        .sort()
    ).toEqual(['CLOSED_PLANAR', 'OPEN_PLANAR']);
    expect(processContourHoles([], [])).toEqual([]);
  });
});

it('traces an outline with more points than the call stack has room for', () => {
  // A comb of one-voxel teeth has a long outline on a small image.
  const size = 200;
  const rows = Array.from({ length: size }, (_, y) =>
    Array.from({ length: size }, (_, x) =>
      y === 0 || x % 2 === 0 ? 1 : 0
    ).join('')
  );
  const [{ sliceContours }] = trace(rows);
  const [{ contours }] = sliceContours;
  expect(contours).toHaveLength(1);
  expect(contours[0].type).toBe('CLOSED_PLANAR');
  expect(contours[0].contourPoints.length).toBeGreaterThan(30000);
});

it('has no contour for a segment without voxels', () => {
  expect(trace(['010', '000'], [1, 2])).toMatchObject([
    { segment: { segmentIndex: 1 }, sliceContours: [{ sliceIndex: 0 }] },
    { segment: { segmentIndex: 2 }, sliceContours: [] },
  ]);
});

describe('largest bidirectional', () => {
  const measure = (rows, isStack, indices = [1]) => {
    const { dimensions, scalarData, ...grid } = plane(rows);
    const segmentationInfo = isStack
      ? [{ ...grid, dimensions, scalarData }]
      : {
          ...grid,
          dimensions: [dimensions[0], dimensions[1], 2],
          scalarData: Uint8Array.from([
            ...new Uint8Array(scalarData.length),
            ...scalarData,
          ]),
        };
    const before = JSON.stringify(segmentationInfo);
    const result = worker.getSegmentLargestBidirectionalInternal({
      segmentationInfo,
      indices,
      isStack,
    });
    expect(JSON.stringify(segmentationInfo)).toBe(before);
    return result;
  };

  describe.each([
    ['volume', false],
    ['stack', true],
  ])('of a %s', (_, isStack) => {
    it('measures a single voxel and a block at the outer edge', () => {
      const [voxel] = measure(['0000', '0010', '0000'], isStack);
      expect(voxel.maxMajor).toBeCloseTo(1, 5);
      expect(voxel.maxMinor).toBeCloseTo(1, 5);
      const block = Array.from({ length: 11 }, (_, y) =>
        y && y < 10 ? '01111111110' : '00000000000'
      );
      // 9 x 9 voxels, corner to corner without the cut corners.
      expect(measure(block, isStack)[0].maxMajor).toBeCloseTo(
        Math.hypot(9, 8),
        5
      );
    });

    it.each([
      ['left', ['1110', '1110', '1110']],
      ['right', ['0111', '0111', '0111']],
    ])('measures a block at the %s border', (_name, rows) => {
      expect(measure(rows, isStack)[0].maxMajor).toBeCloseTo(
        Math.hypot(3, 2),
        5
      );
    });

    it('does not span a gap of one voxel', () => {
      const [{ maxMajor }] = measure(
        ['0000000', '1110111', '0000000'],
        isStack
      );
      expect(maxMajor).toBeCloseTo(3, 5);
    });

    it('does not read the next row beyond the right border', () => {
      const [{ maxMajor }] = measure(['1001', '1000', '1001'], isStack);
      expect(maxMajor).toBeCloseTo(3, 5);
    });
  });
});

it.each([
  [-133.625, '-133.625'],
  [12.345678901234567, '12.3457'],
  [-0.00001, '0'],
  [5.001, '5.001'],
  [-123456789.12345679, '-123456789.1235'],
])('writes %d as the decimal string %s', (value, text) => {
  expect(decimalString(value)).toBe(text);
  expect(decimalString(value).length).toBeLessThanOrEqual(16);
});
it('refuses a coordinate that is not a number', () => {
  expect(() => decimalString(NaN)).toThrow('Invalid contour coordinate');
});
