import * as comlink from 'comlink';
import vtkImageMarchingSquares from '@kitware/vtk.js/Filters/General/ImageMarchingSquares';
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
import { traceWholeSlices } from './wholeSliceTracer';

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

describe('the contours of a labelmap', () => {
  const traceSets = (planes, indices) =>
    worker.generateContourSetsFromLabelmapImages({ planes, indices });
  const turn = ([a, b, c]) => {
    const [sinA, sinB, sinC] = [a, b, c].map(Math.sin);
    const [cosA, cosB, cosC] = [a, b, c].map(Math.cos);
    return [
      cosA * cosB,
      sinA * cosB,
      -sinB,
      cosA * sinB * sinC - sinA * cosC,
      sinA * sinB * sinC + cosA * cosC,
      cosB * sinC,
      cosA * sinB * cosC + sinA * sinC,
      sinA * sinB * cosC - cosA * sinC,
      cosB * cosC,
    ];
  };
  const directions = {
    'straight slices': axial,
    'sagittal slices': [0, 1, 0, 0, 0, -1, -1, 0, 0],
    'slices tilted by 25 degrees': turn([0, (25 * Math.PI) / 180, 0]),
    'slices turned about all axes': turn([0.31, -0.17, 2.2]),
  };
  // The rows of a slice, and how many outlines each of its segments has.
  const shapes = {
    'a segment on every border and in every corner': [
      ['1222223', '8000004', '8000004', '7666665'],
      [1, 1, 1, 1, 1, 1, 1, 1],
    ],
    'a segment with a hole, an island in it and a hole in the island': [
      [
        '111111111',
        '100000001',
        '101111101',
        '101000101',
        '101020101',
        '101000101',
        '101111101',
        '100000001',
        '111111111',
      ],
      [4, 1],
    ],
    'segments that touch, one of them around another': [
      ['11222', '11232', '44222', '44000'],
      [1, 2, 1, 1],
    ],
    'a segment in several pieces, two of them corner to corner': [
      ['1000110', '0100110', '0000000', '1110002'],
      [4, 1],
    ],
    'a segment on the whole slice': [['111', '111'], [1]],
  };
  const labelsOf = (rows) =>
    [...new Set(rows.join(''))].map(Number).filter(Boolean).sort();

  // The filter prints a time for every image.
  beforeEach(() => {
    jest.spyOn(console, 'time').mockImplementation(() => {});
    jest.spyOn(console, 'timeEnd').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['inside', 2, 1],
    ['in the top left corner', 0, 0],
    ['at the top', 2, 0],
    ['in the top right corner', 4, 0],
    ['at the right', 4, 2],
    ['in the bottom right corner', 4, 3],
    ['at the bottom', 1, 3],
    ['in the bottom left corner', 0, 3],
    ['at the left', 0, 1],
  ])('close around a single pixel %s', (_, i, j) => {
    const scalarData = new Uint8Array(20);
    scalarData[5 * j + i] = 1;
    const grid = { origin: [10, 20, 30], spacing: [2, 4, 1], direction: axial };
    const [x, y] = [10 + 2 * i, 20 + 4 * j];
    expect(
      traceSets([{ ...grid, dimensions: [5, 4, 1], scalarData }], [1])
    ).toEqual([
      {
        segment: { segmentIndex: 1 },
        sliceContours: [
          {
            sliceIndex: 0,
            contours: [
              { type: 'CLOSED_PLANAR', contourPoints: [0, 1, 2, 3, 0] },
            ],
            polyData: {
              points: [
                [x - 1, y, 30],
                [x, y - 2, 30],
                [x + 1, y, 30],
                [x, y + 2, 30],
              ],
              lines: [
                { a: 0, b: 1 },
                { a: 1, b: 2 },
                { a: 3, b: 0 },
                { a: 2, b: 3 },
              ],
            },
          },
        ],
      },
    ]);
  });

  it.each(Object.entries(shapes))(
    'pass halfway between its pixels and the others: %s',
    (_, [rows, outlines]) => {
      const labels = labelsOf(rows);
      const sets = traceSets([plane(rows)], labels);
      expect(sets.map(({ segment }) => segment.segmentIndex)).toEqual(labels);
      sets.forEach(({ sliceContours: [slice, ...others] }, n) => {
        const is = (i, j) => rows[j]?.[i] === String(labels[n]);
        const halfway = [];
        rows.forEach((row, j) =>
          [...row].forEach((__, i) => {
            if (!is(i, j)) return;
            if (!is(i - 1, j)) halfway.push([i - 0.5, j, 0]);
            if (!is(i + 1, j)) halfway.push([i + 0.5, j, 0]);
            if (!is(i, j - 1)) halfway.push([i, j - 0.5, 0]);
            if (!is(i, j + 1)) halfway.push([i, j + 0.5, 0]);
          })
        );
        const { contours, polyData } = slice;
        expect(others).toEqual([]);
        expect(polyData.points.map(String).sort()).toEqual(
          halfway.map(String).sort()
        );
        expect(contours).toHaveLength(outlines[n]);
        // Every point is on one outline, and every outline returns to its start.
        expect(
          contours.flatMap(({ contourPoints: [start, ...points] }) => {
            expect(points.at(-1)).toBe(start);
            return points;
          })
        ).toHaveLength(halfway.length);
      });
    }
  );

  it('mark the outlines around and in a hole', () => {
    const [rows] =
      shapes['a segment with a hole, an island in it and a hole in the island'];
    const types = traceSets([plane(rows)], [1, 2]).map(({ sliceContours }) =>
      sliceContours[0].contours.map(({ type }) => type)
    );
    expect(types).toEqual([
      Array(4).fill('CLOSEDPLANAR_XOR'),
      ['CLOSED_PLANAR'],
    ]);
  });

  it('come from the slices that have the segment, by their number', () => {
    const planes = [['000'], ['010'], ['000'], ['220'], ['221']].map(plane);
    const slicesOf = (sets) =>
      sets.map(({ segment, sliceContours }) => [
        segment.segmentIndex,
        sliceContours.map(({ sliceIndex }) => sliceIndex),
      ]);
    expect(slicesOf(traceSets(planes, [1, 2, 3]))).toEqual([
      [1, [1, 4]],
      [2, [3, 4]],
      [3, []],
    ]);
    expect(slicesOf(traceSets([plane(['000'])], [1]))).toEqual([[1, []]]);
    expect(traceSets([], [1])).toEqual([
      { segment: { segmentIndex: 1 }, sliceContours: [] },
    ]);
  });

  describe('have the points of a walk over the whole slice, to the last digit', () => {
    // Two labels that need a wider array. Without their upper bits they would
    // be segment 1, which is on the same slices, and the background.
    const replace = (labels) => (label) => labels[label] ?? label;
    const storages = [
      ['8 bits', Uint8Array, replace({})],
      ['16 bits', Uint16Array, replace({ 2: 257, 5: 256 })],
      ['32 bits', Uint32Array, replace({ 2: 65537, 5: 65536 })],
    ];
    const grids = {
      'around zero': ([columns, rows]) => ({
        origin: [-0.7 * (columns / 2), -0.3 * (rows / 2), 0],
        spacing: [0.7, 0.3, 1],
      }),
      'far from zero': () => ({
        origin: [-311.37, 254.81, -873.625],
        spacing: [0.976562, 0.703125, 3.27],
      }),
    };

    describe.each(Object.entries(directions))('on %s', (_, direction) => {
      it.each(storages)('stored with %s', (__, Labels, toStored) => {
        for (const [rows] of Object.values(shapes)) {
          const { dimensions, scalarData } = plane(rows);
          const planes = Object.values(grids).map((grid) => ({
            ...grid(dimensions),
            direction,
            dimensions,
            scalarData: Labels.from(scalarData, toStored),
          }));
          const indices = labelsOf(rows).map(toStored);
          expect(traceSets(planes, indices)).toEqual(
            traceWholeSlices({ planes, indices })
          );
        }
      });
    });

    it.each([1, 2, 3, 4])('for random masks, seed %d', (seed) => {
      let state = seed;
      const random = () => (state = (state * 16807) % 2147483647) / 2147483647;
      const pick = (list) => list[Math.floor(random() * list.length)];
      for (let n = 0; n < 40; n++) {
        const dimensions = [pick([1, 5, 16, 33]), pick([1, 4, 17, 30]), 1];
        const [columns, rows] = dimensions;
        const direction = pick([
          ...Object.values(directions),
          turn([6 * random(), 6 * random(), 6 * random()]),
        ]);
        const [, Labels, toStored] = pick(storages);
        const isNoise = random() < 0.4;
        const makePlane = () => {
          const scalarData = new Labels(columns * rows);
          if (isNoise)
            scalarData.forEach((__, i) => {
              if (random() < 0.4) scalarData[i] = toStored(pick([1, 2, 5]));
            });
          // Discs over one another, and some that erase
          for (let disc = 0; !isNoise && disc < 6; disc++) {
            const [x, y] = [columns * random(), rows * random()];
            const radius = 1 + (columns * random()) / 3;
            const label = toStored(pick([0, 1, 2, 5]));
            for (let j = 0; j < rows; j++)
              for (let i = 0; i < columns; i++)
                if (Math.hypot(i - x, j - y) < radius)
                  scalarData[j * columns + i] = label;
          }
          return {
            ...pick(Object.values(grids))(dimensions),
            direction,
            dimensions,
            scalarData,
          };
        };
        const planes = Array.from({ length: pick([1, 3]) }, makePlane);
        const before = planes.map(({ scalarData }) => scalarData.slice());
        // One that no voxel has, one asked for twice, and the background
        const indices = pick([[1], [5, 1, 2], [1, 9, 2], [2, 2], [0, 1]]).map(
          toStored
        );
        const sets = traceSets(planes, indices);
        expect(sets).toEqual(traceWholeSlices({ planes, indices }));
        expect(planes.map(({ scalarData }) => scalarData)).toEqual(before);
      }
    });
  });

  describe('cost', () => {
    /** The cells that the filter looks at. A cell lies between four pixels. */
    function countCells(run) {
      let cells = 0;
      jest
        .spyOn(vtkImageMarchingSquares, 'newInstance')
        .mockImplementation((options) => {
          const filter = {};
          vtkImageMarchingSquares.extend(filter, {}, options);
          const { produceLines } = filter;
          filter.produceLines = (...args) => {
            cells++;
            produceLines(...args);
          };
          return filter;
        });
      run();
      return cells;
    }
    /** Blocks of 3 x 2, 1 x 1 and 5 x 4 pixels in a square slice. */
    const blocks = (size) => {
      const scalarData = new Uint8Array(size * size);
      const paint = (label, left, top, width, height) => {
        for (let j = top; j < top + height; j++)
          scalarData.fill(label, j * size + left, j * size + left + width);
      };
      paint(1, 0, 0, 3, 2);
      paint(2, size - 1, 3, 1, 1);
      paint(3, size - 7, size - 5, 5, 4);
      return {
        dimensions: [size, size, 1],
        scalarData,
        origin: [0, 0, 0],
        spacing: [1, 1, 1],
        direction: axial,
      };
    };

    it.each([16, 64, 256])(
      'the cells at the pixels of each segment, on a slice of %d pixels a side',
      (size) => {
        const planes = [blocks(size), blocks(size)];
        planes[1].scalarData.fill(0);
        const cells = countCells(() => traceSets(planes, [1, 2, 3, 4]));
        // One more than the pixels in each direction, for the empty border.
        expect(cells).toBe(4 * 3 + 2 * 2 + 6 * 5);
      }
    );

    it('the same reads of a slice, however many segments it lacks', () => {
      const countReads = (indices) => {
        const slice = blocks(32);
        const { scalarData } = slice;
        let reads = 0;
        slice.scalarData = new Proxy(scalarData, {
          get(_, key) {
            const value = scalarData[key];
            if (typeof value === 'function') {
              // A built-in search can read all of it.
              return (...args) => {
                reads += scalarData.length;
                return value.apply(scalarData, args);
              };
            }
            if (typeof key === 'string' && Number(key) >= 0) reads++;
            return value;
          },
        });
        traceSets([slice], indices);
        return reads;
      };
      const reads = countReads([1, 2]);
      expect(reads).toBeGreaterThanOrEqual(32 * 32);
      expect(
        countReads([1, 2, ...Array.from({ length: 50 }, (_, i) => 10 + i)])
      ).toBe(reads);
    });
  });
});

describe('largest bidirectional', () => {
  const measure = (rows, isStack, geometry = {}, indices = [1]) => {
    const { dimensions, scalarData, ...grid } = { ...plane(rows), ...geometry };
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

  /** The lengths are those of the axes, and the axes are perpendicular. */
  const expectAxes = ({ majorAxis, minorAxis, maxMajor, maxMinor }) => {
    const [major, minor] = [majorAxis, minorAxis].map(([from, to]) =>
      Array.from(from, (value, axis) => value - to[axis])
    );
    expect(Math.hypot(...major)).toBeCloseTo(maxMajor, 4);
    expect(Math.hypot(...minor)).toBeCloseTo(maxMinor, 4);
    const dot = major.reduce(
      (sum, value, axis) => sum + value * minor[axis],
      0
    );
    expect(Math.abs(dot) / (maxMajor * maxMinor)).toBeLessThan(0.011);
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

    // The outline has no two points whose line is perpendicular to the major
    // axis.
    it.each([
      [
        'three voxels',
        ['0000', '0100', '0110', '0000'],
        [1, 1],
        Math.hypot(1, 2),
        // From (0.5, 2) along (1, -2) to the slope from (1, 0.5) to (1.5, 1).
        Math.hypot(2 / 3, 4 / 3),
      ],
      [
        'a block of pixels that are not square',
        ['0000', '0110', '0110', '0000'],
        [0.5, 0.7],
        Math.hypot(0.5, 1.4),
        // From (1.25, 0.7) along (-1.4, 0.5) to the left side at x = 0.25.
        Math.hypot(1, 0.5 / 1.4),
      ],
    ])('measures %s', (_name, rows, spacing, major, minor) => {
      const results = measure(rows, isStack, { spacing: [...spacing, 1] });
      expect(results).toHaveLength(1);
      expect(results[0].maxMajor).toBeCloseTo(major, 5);
      expect(results[0].maxMinor).toBeCloseTo(minor, 5);
      expectAxes(results[0]);
    });

    it('finds a minor axis that ends between two outline points', () => {
      const rows = ['00000', '01110', '01110', '00000'];
      const [result] = measure(rows, isStack);
      expect(result.maxMajor).toBeCloseTo(Math.hypot(3, 1), 5);
      // From (2, 0.5) along (-1, 3) to the bottom side at y = 2.5.
      expect(result.maxMinor).toBeCloseTo(Math.hypot(2 / 3, 2), 5);
      expectAxes(result);
    });

    it('does not take a minor axis across a gap', () => {
      const rows = ['0000000', '0111110', '0000000', '0111110', '0000000'];
      const [result] = measure(rows, isStack);
      expect(result.maxMajor).toBeCloseTo(5, 5);
      expect(result.maxMinor).toBeCloseTo(1, 5);
      expectAxes(result);
    });

    it('measures every lesion, in a turned plane far from the origin', () => {
      const [a, b] = [0.31, 0.17];
      const grid = {
        origin: [-311.37, 254.81, -873.625],
        direction: [
          ...[Math.cos(a), 0, Math.sin(a)],
          ...[Math.sin(a) * Math.sin(b), Math.cos(b)],
          -Math.cos(a) * Math.sin(b),
          ...[-Math.sin(a) * Math.cos(b), Math.sin(b)],
          Math.cos(a) * Math.cos(b),
        ],
        spacing: [0.3, 0.4, 0.3],
      };
      for (let turn = 0; turn < 24; turn++) {
        const [cos, sin] = [Math.cos(turn / 4), Math.sin(turn / 4)];
        const rows = Array.from({ length: 16 }, (_, j) =>
          Array.from({ length: 18 }, (_, i) => {
            const [x, y] = [0.3 * (i - 8.3), 0.4 * (j - 7.6)];
            const along = (x * cos + y * sin) / 1.9;
            const across = (y * cos - x * sin) / 1.2;
            return along ** 2 + across ** 2 <= 1 ? '1' : '0';
          }).join('')
        );
        const results = measure(rows, isStack, grid);
        expect(results).toHaveLength(1);
        // An ellipse of 3.8 by 2.4 mm, up to the diagonal of a pixel.
        expect(Math.abs(results[0].maxMajor - 3.8)).toBeLessThan(0.5);
        expect(Math.abs(results[0].maxMinor - 2.4)).toBeLessThan(0.5);
        expectAxes(results[0]);
      }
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
