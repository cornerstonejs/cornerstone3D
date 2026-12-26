import { Clipper } from 'clipper2-ts';
import {
  applyBoolean,
  BooleanOp,
  splitSelfIntersections,
} from '../src/utilities/contourSegmentation/clipperBooleanOps';
import { area, dense } from './contourScene';

// Clipper rounds to four decimals, and looks for its spikes after that.
const grid = (value) => Math.round(value * 1e4);
const turnsBack = (a, b, c) => {
  const [x, y] = [grid(b.x) - grid(a.x), grid(b.y) - grid(a.y)];
  const [u, v] = [grid(c.x) - grid(b.x), grid(c.y) - grid(b.y)];
  return x * v === y * u && x * u + y * v <= 0;
};
const hasSpike = (path) =>
  path.some((point, i) =>
    turnsBack(path.at(i - 1), point, path[(i + 1) % path.length])
  );

// Clipper loops until the memory is full on some paths with a spike. Fail
// before it gets one, so that this file can never hang.
beforeEach(() => {
  const run = Clipper.booleanOpDWithPolyTree;
  jest
    .spyOn(Clipper, 'booleanOpDWithPolyTree')
    .mockImplementation((type, subjects, clips, ...rest) => {
      if ([...subjects, ...(clips ?? [])].some(hasSpike))
        throw new Error('Clipper got a path with a spike');
      return run(type, subjects, clips, ...rest);
    });
});
afterEach(() => jest.restoreAllMocks());

describe('an outline that runs back over itself', () => {
  // The end of a nearly flat stroke, on which Clipper never returned
  const flat = [
    [95, 200],
    [102, 201],
    [205, 200],
    [206.6667, 200],
    [206.7556, 200],
  ];

  it.each(flat.map((_, start) => start))(
    'returns for a nearly flat stroke from its point %i',
    (start) => {
      const stroke = [...flat.slice(start), ...flat.slice(0, start)];
      const pieces = splitSelfIntersections(stroke);
      expect(pieces).toHaveLength(1);
      expect(area(pieces[0].outer)).toBeCloseTo(55, 6);
      const box = {
        outer: [
          [90, 190],
          [210, 190],
          [210, 210],
          [90, 210],
        ],
      };
      const [rest] = applyBoolean(
        [box],
        [{ outer: stroke }],
        BooleanOp.Difference
      );
      expect(area(rest.outer) - area(rest.holes[0])).toBeCloseTo(2400 - 55, 6);
    }
  );

  it('sees a spike that is only straight on the grid of Clipper', () => {
    const rough = flat.map(([x, y], i) => [x, y + (i % 2 ? 1e-7 : -1e-7)]);
    expect(splitSelfIntersections(rough)).toHaveLength(1);
  });

  it('has no region when it is nothing but a line', () => {
    const line = [
      [0, 0],
      [5, 5],
      [10, 10],
      [5, 5],
    ];
    const box = {
      outer: [
        [0, 0],
        [4, 0],
        [4, 4],
        [0, 4],
      ],
    };
    expect(splitSelfIntersections(line)).toEqual([]);
    expect(applyBoolean([box], [{ outer: line }], BooleanOp.Union)).toEqual([
      box,
    ]);
    expect(
      applyBoolean([{ outer: line }], [box], BooleanOp.Intersection)
    ).toEqual([]);
  });

  it('keeps the points of an outline without a spike', () => {
    const box = dense([
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
    ]);
    splitSelfIntersections(box);
    const [[, [path]]] = Clipper.booleanOpDWithPolyTree.mock.calls;
    expect(path.map(({ x, y }) => [x, y])).toEqual(box);
  });
});

describe('two closed walks along the lines of a grid', () => {
  const SIZE = 6;
  const random = (seed) => () =>
    (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const walk = (next) => {
    const place = () => Math.floor(next() * (SIZE + 1));
    const ring = [[place(), place()]];
    const turns = 4 + 2 * Math.floor(next() * 5);
    for (let i = 1; i < turns; i++) {
      const [x, y] = ring.at(-1);
      ring.push(i % 2 ? [place(), y] : [x, place()]);
    }
    return [...ring, [ring[0][0], ring.at(-1)[1]]];
  };
  const isInside = (ring, x, y) =>
    ring.reduce((odd, [ax, ay], i) => {
      const [bx, by] = ring[(i + 1) % ring.length];
      const crosses = ay > y !== by > y && ax === bx && x < ax;
      return odd !== crosses;
    }, false);
  const cells = Array.from({ length: SIZE * SIZE }, (_, i) => [
    (i % SIZE) + 0.5,
    Math.floor(i / SIZE) + 0.5,
  ]);

  it.each([
    ['Union', (a, b) => a || b],
    ['Intersection', (a, b) => a && b],
    ['Difference', (a, b) => a && !b],
  ])('give the right cells for %s', (name, expected) => {
    const wrong = [];
    for (let seed = 0; seed < 300; seed++) {
      const next = random(seed * 7 + 3);
      const [a, b] = [walk(next), walk(next)];
      const rings = applyBoolean(
        [{ outer: a }],
        [{ outer: b }],
        BooleanOp[name]
      ).flatMap(({ outer, holes = [] }) => [outer, ...holes]);
      const isRight = cells.every(
        ([x, y]) =>
          expected(isInside(a, x, y), isInside(b, x, y)) ===
          rings.reduce((odd, ring) => odd !== isInside(ring, x, y), false)
      );
      if (!isRight) wrong.push(seed);
    }
    expect(wrong).toEqual([]);
  });
});
