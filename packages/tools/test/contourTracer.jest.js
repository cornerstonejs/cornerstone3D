import * as comlink from 'comlink';
import { utilities } from '@cornerstonejs/core';
import '../src/workers/computeWorker';
import contourFinder from '../src/utilities/contours/contourFinder';
import AnnotationToPointData from '../src/utilities/contours/AnnotationToPointData';
import { processContourHoles } from '../src/utilities/contours/detectContourHoles';
import { getDeduplicatedVTKPolyDataPoints } from '../src/utilities/contours/getDeduplicatedVTKPolyDataPoints';
import {
  contourData,
  decimalString,
} from '../src/utilities/contours/rtContour';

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
it('gives applications the same decimal strings', () => {
  expect(AnnotationToPointData.decimalString(12.345678901234567)).toBe(
    '12.3457'
  );
});
it('refuses a coordinate that is not a number', () => {
  expect(() => decimalString(NaN)).toThrow('Invalid contour coordinate');
});

describe('the points of a written contour', () => {
  const log = utilities.logger.toolsLog.getLogger('rtContour');
  let warn;
  beforeEach(() => {
    warn = jest.spyOn(log, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  // A slice turned about two axes, far from the origin.
  const [a, b] = [0.31, 0.17];
  const row = [Math.cos(a), 0, Math.sin(a)];
  const column = [
    Math.sin(a) * Math.sin(b),
    Math.cos(b),
    -Math.cos(a) * Math.sin(b),
  ];
  const place = ([x, y]) =>
    [-311.37, 254.81, -873.625].map((v, i) => v + x * row[i] + y * column[i]);
  const flat = (point) =>
    [row, column].map((axis) =>
      axis.reduce((sum, v, i) => sum + v * point[i], 0)
    );
  /** Steps of `run` points across and one point up, and a straight way back. */
  const stairs = (count, run, step = 0.4) => {
    const points = [];
    for (let i = 0; i < count; i++)
      for (let j = 0; j < run; j++)
        points.push([(i * run + j) * step, i * step]);
    const [right, top] = points.at(-1);
    for (let y = top - step; y > 0; y -= step) points.push([right, y]);
    return points;
  };
  const read = ({ NumberOfContourPoints, ContourData }) => {
    const numbers = ContourData.map(Number);
    expect(numbers).toHaveLength(3 * NumberOfContourPoints);
    return Array.from({ length: NumberOfContourPoints }, (_, i) =>
      numbers.slice(3 * i, 3 * i + 3)
    );
  };
  const area = (points) =>
    Math.abs(
      points.map(flat).reduce((sum, [x, y], i, all) => {
        const [u, v] = all[(i + 1) % all.length];
        return sum + (x * v - y * u) / 2;
      }, 0)
    );
  const distance = (point, ring) =>
    Math.min(
      ...ring.map((from, i) => {
        const to = ring[(i + 1) % ring.length];
        const [u, v] = [to, point].map((p) => p.map((x, k) => x - from[k]));
        const dot = (p, q) => p.reduce((sum, x, k) => sum + x * q[k], 0);
        const t = Math.min(1, Math.max(0, dot(u, v) / dot(u, u)));
        return Math.hypot(...v.map((x, k) => x - t * u[k]));
      })
    );
  const fourDecimals = (points) =>
    points.map((p) => p.map((v) => Number(v.toFixed(4))));

  it('stay as they are while the value fits in DS', () => {
    const ring = stairs(40, 20).map(place);
    const written = read(contourData(ring));
    expect(written).toEqual(fourDecimals(ring));
    // The line back to the first point is implied.
    expect(read(contourData([...ring, ring[0]]))).toEqual(written);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['exact', (v) => v],
    ['single precision', Math.fround],
  ])('keep the corners and the shape of a longer value, %s', (_, store) => {
    const steps = 150;
    const ring = stairs(steps, 20).map((p) => place(p).map(store));
    const result = contourData(ring);
    const written = read(result);
    expect(result.ContourData.join('\\').length).toBeLessThanOrEqual(65534);
    // Two corners for each step.
    expect(written.length).toBeGreaterThanOrEqual(2 * steps - 1);
    expect(written.length).toBeLessThan(2 * steps + 40);
    const known = new Set(fourDecimals(ring).map(String));
    expect(written.every((p) => known.has(String(p)))).toBe(true);
    // No point of the outline is farther from it than the rounding explains.
    expect(Math.max(...ring.map((p) => distance(p, written)))).toBeLessThan(
      2e-4
    );
    expect(Math.abs(area(written) - area(ring))).toBeLessThan(0.05);
    expect(warn).not.toHaveBeenCalled();
  });

  it('keep a bend of a thousandth of a millimetre, in the slice and out of it', () => {
    const ring = stairs(150, 20).map(place);
    const normal = [
      row[1] * column[2] - row[2] * column[1],
      row[2] * column[0] - row[0] * column[2],
      row[0] * column[1] - row[1] * column[0],
    ];
    for (const [index, axis] of [
      [205, column],
      [1210, normal],
    ])
      ring[index] = ring[index].map((v, i) => v + 0.001 * axis[i]);
    const written = new Set(read(contourData(ring)).map(String));
    const [inside, outside] = fourDecimals([ring[205], ring[1210]]).map(String);
    expect(written.has(inside)).toBe(true);
    expect(written.has(outside)).toBe(true);
  });

  it.each([0, 1, 2])('keep a bend along patient axis %d', (axis) => {
    const ring = stairs(150, 20).map(([x, y]) => {
      const point = [x - 311.3712, y - 254.8137];
      point.splice(axis, 0, 905.1234);
      return point;
    });
    ring[1210][axis] += 0.001;
    const written = read(contourData(ring));
    expect(written.length).toBeLessThan(400);
    expect(written).toContainEqual(fourDecimals([ring[1210]])[0]);
  });

  it('keep a spike that returns on its own line', () => {
    const ring = stairs(150, 20);
    const tip = [-1, 0];
    ring.splice(0, 1, [0, 0], [-0.5, 0], tip, [-0.2, 0], [0.1, 0]);
    const written = new Set(read(contourData(ring.map(place))).map(String));
    expect(written.has(String(fourDecimals([place(tip)])[0]))).toBe(true);
  });

  it('all stay, with a warning, if none is on a straight run or the line is open', () => {
    const circle = Array.from({ length: 3000 }, (_, i) => {
      const angle = (2 * Math.PI * i) / 3000;
      return place([200 * Math.cos(angle), 200 * Math.sin(angle)]);
    });
    expect(read(contourData(circle))).toEqual(fourDecimals(circle));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/3000 points takes \d+ bytes.*UN/);
    const line = stairs(150, 20).map(place);
    expect(read(contourData(line, false))).toEqual(fourDecimals(line));
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('are refused if there are none', () => {
    expect(() => contourData([])).toThrow('Empty contour');
  });
});
