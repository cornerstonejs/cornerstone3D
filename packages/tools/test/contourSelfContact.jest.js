import { eventTarget } from '@cornerstonejs/core';
import { annotation, Enums } from '../src';
import { validRegion } from '../src/utilities/contours/region';
import { replaceContours } from '../src/utilities/contourSegmentation/replaceContours';
import {
  area,
  corners,
  dense,
  history,
  Livewire,
  openContourScene,
} from './contourScene';

describe('the check of an outline with a hole', () => {
  const box = corners(0, 10);
  const inner = corners(1, 2);
  // Two squares that meet at (5, 5), as one ring
  const lobes = [
    [0, 0],
    [5, 0],
    [5, 5],
    [10, 5],
    [10, 10],
    [5, 10],
    [5, 5],
    [0, 5],
  ];
  // Three triangles that meet at (5, 5)
  const petals = [
    [5, 5],
    [0, 0],
    [4, 0],
    [5, 5],
    [10, 2],
    [10, 6],
    [5, 5],
    [6, 10],
    [2, 10],
  ];
  const spur = [[0, 0], [10, 0], [8, 0], ...box.slice(2)];
  const cases = [
    ['a square', box, inner, true],
    ['two lobes that meet at a point', lobes, inner, true],
    [
      'two lobes that start at that point',
      [...lobes.slice(2), ...lobes.slice(0, 2)],
      inner,
      true,
    ],
    [
      'three lobes that meet at a point',
      petals,
      [
        [2, 1],
        [3, 1],
        [3, 2],
      ],
      true,
    ],
    ['a point that is there twice', [...box, box[3]], inner, true],
    [
      'a first point that is there three times',
      [box[0], box[0], ...box, box[0]],
      inner,
      true,
    ],
    ['a line that runs back over itself', spur, inner, false],
    [
      'two edges that cross',
      [
        [0, 0],
        [10, 0],
        [0, 10],
        [8, 10],
      ],
      [
        [3, 1],
        [4, 1],
        [4, 2],
        [3, 2],
      ],
      false,
    ],
    [
      'two passes that cross at a point',
      [
        [0, 0],
        [10, 0],
        [5, 5],
        [1, 9],
        [9, 9],
        [5, 5],
      ],
      [
        [3, 1],
        [4, 1],
        [4, 2],
        [3, 2],
      ],
      false,
    ],
    [
      'two lobes that share an edge',
      [
        [0, 0],
        [5, 0],
        [5, 5],
        [10, 5],
        [10, 0],
        [5, 0],
        [5, 5],
        [0, 5],
      ],
      inner,
      false,
    ],
    [
      'a hole outside',
      box,
      [
        [5, 11],
        [7, 11],
        [7, 9],
        [5, 9],
      ],
      false,
    ],
    [
      'a hole at the edge',
      box,
      [
        [0, 2],
        [3, 2],
        [2, 3],
      ],
      false,
    ],
    [
      'a hole that crosses itself',
      box,
      [
        [1, 1],
        [6, 1],
        [1, 6],
        [5, 6],
      ],
      false,
    ],
    ['a hole that repeats a point', box, [...inner, inner[3]], false],
    [
      'no area',
      [
        [0, 0],
        [1, 1],
        [2, 2],
      ],
      inner,
      false,
    ],
  ];
  const root = Math.SQRT1_2;
  const planes = {
    axial: { normal: [0, 0, 1], place: ([x, y]) => [x, y, 0] },
    oblique: {
      normal: [0, -root, root],
      place: ([x, y]) => [x - 137.3, y * root + 61.7, y * root - 412.9],
    },
  };

  describe.each(Object.entries(planes))('on an %s plane', (_, plane) => {
    it.each(cases)('with %s', (_name, outer, hole, expected) => {
      const added = { polyline: hole.map(plane.place) };
      const contour = {
        closed: true,
        polyline: outer.map(plane.place),
        holes: [added],
      };
      const record = {
        metadata: { viewPlaneNormal: plane.normal },
        data: { contour },
      };
      expect(validRegion(record, contour, added)).toBe(expected);
    });
  });
});

describe('strokes on an outline that touches itself', () => {
  let scene;
  const refused = [];
  const listener = ({ detail }) => refused.push(detail);
  beforeEach(async () => {
    scene = await openContourScene({ slices: 1, interpolation: false });
    refused.length = 0;
    eventTarget.addEventListener(Enums.Events.CHANGE_REFUSED, listener);
  });
  afterEach(() => {
    eventTarget.removeEventListener(Enums.Events.CHANGE_REFUSED, listener);
    scene.close();
  });

  const eight = ([x, y] = [8, 8], w = 6, h = 3) =>
    Array.from({ length: 80 }, (_, i) => {
      const angle = ((i + 0.3) * Math.PI) / 40;
      return [x + w * Math.cos(angle), y - h * Math.sin(2 * angle)];
    });
  const contourArea = ({ polyline, holes = [] }) =>
    holes.reduce((sum, hole) => sum - area(hole.polyline), area(polyline));
  const size = () =>
    scene
      .contours()
      .reduce((sum, { data }) => sum + contourArea(data.contour), 0);
  const disc = (radius) => area(scene.circle([0, 0], radius));

  /** Every action is one step, changes the area by this much and comes back. */
  function expectSteps(...actions) {
    const sizes = [size()];
    actions.forEach(([act, change], i) => {
      act();
      expect(refused).toEqual([]);
      expect(history.cursor).toBe(i + 1);
      expect((size() - sizes[i]) / change).toBeCloseTo(1, 1);
      sizes.push(size());
    });
    for (let i = actions.length - 1; i >= 0; i--) {
      expect(history.undo()).toBe(true);
      expect(size()).toBeCloseTo(sizes[i], 6);
    }
    for (let i = 1; i <= actions.length; i++) {
      expect(history.redo()).toBe(true);
      expect(size()).toBeCloseTo(sizes[i], 6);
    }
  }

  it('cuts a hole into each lobe of a figure eight', () => {
    const cut = (x) => () => scene.ring([x, 8], 1, { cut: true });
    expectSteps(
      [() => scene.draw(eight()), 48],
      [cut(11.5), -disc(1)],
      [cut(4.5), -disc(1)]
    );
    expect(scene.contours()).toHaveLength(1);
    expect(scene.contours()[0].data.contour.holes).toHaveLength(2);
    // An import of the same contour is accepted too.
    const copy = structuredClone(scene.contours()[0]);
    annotation.state.removeAllAnnotations();
    expect(() => annotation.state.addAnnotation(copy)).not.toThrow();
    expect(contourArea(scene.contours()[0].data.contour)).toBeCloseTo(
      contourArea(copy.data.contour),
      6
    );
  });

  it('cuts a figure eight out of a disc', () => {
    const cut = () => scene.draw(eight([8, 8], 5, 2.5), { cut: true });
    expectSteps([() => scene.ring([8, 8], 7), disc(7)], [cut, -33.3]);
    expect(scene.contours()[0].data.contour.holes).toHaveLength(2);
  });

  it('adds a figure eight to a ring', () => {
    const before = disc(5) - disc(3);
    scene.ring([8, 8], 5);
    scene.ring([8, 8], 3, { cut: true });
    expect(size()).toBeCloseTo(before, 0);
    scene.draw(eight([13, 8], 2.5, 1.2));
    expect(refused).toEqual([]);
    expect(history.cursor).toBe(3);
    expect(size()).toBeGreaterThan(before + 3);
  });

  it.each([
    [
      'repeats a point',
      dense(corners(3, 13)).flatMap((p, i) => (i === 5 ? [p, p] : [p])),
    ],
    [
      'runs back over itself',
      [
        [3, 3],
        [13, 3],
        [15, 3],
        [13, 3],
        [13, 13],
        [3, 13],
      ],
    ],
  ])('cuts a hole into a livewire outline that %s', (_, points) => {
    scene.store(Livewire.toolName, points);
    expectSteps([() => scene.ring([8, 8], 1, { cut: true }), -disc(1)]);
    expect(scene.contours()).toHaveLength(1);
  });

  it('reports a change that it cannot store', () => {
    scene.ring([8, 8], 5);
    const [record] = scene.contours();
    const { contour } = record.data;
    const outside = corners(1, 2).map(([x, y]) => [x, y, 0]);
    const result = replaceContours(
      scene.target(),
      [],
      [],
      { viewport: scene.viewport },
      [
        {
          annotation: record,
          contour: { ...contour, holes: [{ polyline: outside }] },
        },
      ]
    );
    expect(result).toBe(false);
    expect(refused).toEqual([
      expect.objectContaining({
        reason: 'representation',
        target: scene.target(),
        viewportId: scene.viewport.id,
      }),
    ]);
    expect(record.data.contour.holes).toBeUndefined();
    expect(history.cursor).toBe(1);
  });
});
