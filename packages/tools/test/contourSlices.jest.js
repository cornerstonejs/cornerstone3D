import {
  cache,
  displaySetRegistry,
  Enums,
  geometryLoader,
  metaData,
  utilities,
} from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  PlanarFreehandContourSegmentationTool as Freehand,
  removeTool,
  segmentation,
  unload,
} from '../src';
import {
  addContourStroke,
  removeContourStroke,
} from '../src/utilities/contourSegmentation/applyContourStroke';
import {
  groupBySlice,
  sameSliceAs,
} from '../src/utilities/contourSegmentation/contourPlanes';
import { add, subtract } from '../src/utilities/contourSegmentation';
import AnnotationToPointData from '../src/utilities/contours/AnnotationToPointData';

const frame = 'frame';
const ids = ['slice:0', 'slice:1', 'slice:2'];
const { CLOSED_PLANAR, OPEN_PLANAR } = Enums.ContourType;

/** Three slices, turned about a direction in the slice by some degrees. */
function series({ degrees = 0, first = 0, step = 1 } = {}) {
  const angle = (degrees * Math.PI) / 180;
  const row = [Math.cos(angle), 0, Math.sin(angle)];
  const column = [0, 1, 0];
  const normal = [-Math.sin(angle), 0, Math.cos(angle)];
  const origin = (k) => normal.map((n) => n * (first + k * step));
  return {
    row,
    column,
    normal,
    origin,
    at: (k, [x, y]) => origin(k).map((v, i) => v + x * row[i] + y * column[i]),
  };
}
let stack;
const provider = (type, id) => {
  const k = ids.indexOf(id);
  if (k >= 0 && type === 'imagePlaneModule')
    return {
      frameOfReferenceUID: frame,
      imagePositionPatient: stack.origin(k),
      rowCosines: stack.row,
      columnCosines: stack.column,
      rowPixelSpacing: 1,
      columnPixelSpacing: 1,
    };
};
const box = (a, b) => [
  [a, a],
  [(a + b) / 2, a],
  [b, a],
  [b, b],
  [a, b],
];
const round = (digits) => (point) =>
  point.map((v) => Number(v.toFixed(digits)));
const area = (points) => {
  const flat = points.map((p) => [
    p.reduce((sum, v, i) => sum + v * stack.row[i], 0),
    p[1],
  ]);
  return Math.abs(
    flat.reduce((sum, [x, y], i) => {
      const [u, v] = flat[(i + 1) % flat.length];
      return sum + (x * v - y * u) / 2;
    }, 0)
  );
};
const viewport = () => ({
  id: 'pane',
  renderingEngineId: 'engine',
  type: 'planar',
  element: document.createElement('div'),
  getFrameOfReferenceUID: () => frame,
  getDisplaySets: () => [{ displaySetId: 'ct' }],
  getViewReference: () => reference(1),
  getViewState: () => ({}),
  worldToCanvas: (p) => [
    p.reduce((sum, v, i) => sum + v * stack.row[i], 0),
    p[1],
  ],
  canvasToWorld: (p) => stack.at(1, p),
  isReferenceViewable: () => true,
  render() {},
});
// What the freehand tool stores for a drawing on slice k.
const reference = (k) => ({
  FrameOfReferenceUID: frame,
  displaySetId: 'ct',
  referencedImageId: ids[k],
  sliceIndex: k,
  viewPlaneNormal: stack.normal.map((n) => -n),
});

function load(contours, { source, referencedImageIds = ids } = {}) {
  geometryLoader.createAndCacheGeometry('rt', {
    type: Enums.GeometryType.CONTOUR,
    geometryData: {
      id: 'rt',
      frameOfReferenceUID: frame,
      segmentIndex: 1,
      color: [1, 2, 3],
      data: contours.map((contour) => ({
        type: CLOSED_PLANAR,
        segmentIndex: 1,
        color: [1, 2, 3],
        ...contour,
      })),
    },
  });
  segmentation.addSegmentations([
    {
      segmentationId: 'rt',
      segments: { 1: {}, 2: {} },
      ...(source && { source }),
      representation: {
        type: 'Contour',
        data: { geometryIds: ['rt'], referencedImageIds },
      },
    },
  ]);
  return annotation.state.getAllAnnotations();
}
function draw(points, segmentIndex = 1, k = 1) {
  const item = {
    annotationUID: utilities.uuidv4(),
    metadata: { toolName: Freehand.toolName, ...reference(k) },
    data: {
      segmentation: { segmentationId: 'rt', segmentIndex },
      handles: { points: [] },
      contour: { closed: true, polyline: points.map((p) => stack.at(k, p)) },
    },
  };
  annotation.state.addAnnotation(item);
  return item;
}
const areas = (index = 1) =>
  annotation.state
    .getAllAnnotations()
    .filter((item) => item.data.segmentation.segmentIndex === index)
    .map((item) => Math.round(area(item.data.contour.polyline)));

beforeEach(() => {
  stack = series();
  metaData.addProvider(provider, 1e5);
  displaySetRegistry.add('ct', { imageIds: ids });
  addTool(Freehand);
});
afterEach(() => {
  annotation.state.removeAllAnnotations();
  unload({ segmentationId: 'rt' });
  if (cache.getGeometry('rt')) cache.removeGeometryLoadObject('rt');
  displaySetRegistry.clear();
  metaData.removeProvider(provider);
  removeTool(Freehand);
});

const placed = { source: { displaySetId: 'ct' } };
const slab = { first: -134.25, step: 0.625 };
describe.each([
  ['no source, with an image', {}, {}, { referencedImageId: ids[1] }],
  ['no source and no image', {}, { referencedImageIds: undefined }, {}],
  ['a source and an image', {}, placed, { referencedImageId: ids[1] }],
  ['two decimals', slab, placed, { referencedImageId: ids[1] }, 2],
  ['two decimals, no image', slab, { referencedImageIds: undefined }, {}, 2],
  [
    'two decimals, tilted',
    { degrees: 7 },
    {},
    { referencedImageId: ids[1] },
    2,
  ],
  ['one decimal, tilted', { degrees: 7 }, {}, { referencedImageId: ids[1] }, 1],
])(
  'a stroke on an imported contour with %s',
  (_, place, input, item, digits) => {
    beforeEach(() => {
      stack = series(place);
      const points = box(10, 50).map((p) => stack.at(1, p));
      load(
        [{ ...item, points: digits ? points.map(round(digits)) : points }],
        input
      );
    });
    it('extends it', () => {
      addContourStroke(viewport(), draw(box(30, 58)));
      expect(areas()).toHaveLength(1);
      expect(Math.abs(areas()[0] - 1984)).toBeLessThanOrEqual(
        digits === 1 ? 4 : 1
      );
    });
    it('cuts it', () => {
      removeContourStroke(viewport(), draw(box(30, 58)));
      expect(areas()).toHaveLength(1);
      expect(Math.abs(areas()[0] - 1200)).toBeLessThanOrEqual(
        digits === 1 ? 4 : 1
      );
    });
  }
);

it('leaves the contours of other slices alone', () => {
  load(
    [0, 1, 2].map((k) => ({
      points: box(10, 50).map((p) => stack.at(k, p)),
      referencedImageId: ids[k],
    }))
  );
  addContourStroke(viewport(), draw(box(30, 58)));
  expect(areas().sort()).toEqual([1600, 1600, 1984]);
});

it('combines a drawn segment with an imported one', () => {
  load([
    {
      points: box(10, 50).map((p) => stack.at(1, p)),
      referencedImageId: ids[1],
    },
  ]);
  draw(box(30, 70), 2);
  const [a, b] = [1, 2].map((segmentIndex) => ({
    segmentationId: 'rt',
    segmentIndex,
  }));
  const into = (segmentIndex) => ({
    segmentationId: 'rt',
    segmentIndex,
    label: 'x',
    color: [1, 2, 3],
  });
  subtract(a, b, into(3));
  add(a, b, into(4));
  expect(areas(3)).toEqual([1200]);
  expect(areas(4)).toEqual([2800]);
});

describe('the rule for one slice', () => {
  const contour = (metadata, z = 0, tilt = 0) => ({
    metadata: { FrameOfReferenceUID: frame, ...metadata },
    data: {
      contour: {
        closed: true,
        polyline: box(0, 10).map(([x, y]) => [x, y, z + x * tilt]),
      },
    },
  });
  const same = (a, b) => sameSliceAs(a)(b) && sameSliceAs(b)(a);
  const image = (id) => ({ referencedImageId: id });

  it('trusts the image that both contours name', () => {
    expect(same(contour(image('a')), contour(image('a'), 0.4))).toBe(true);
    expect(same(contour(image('a')), contour(image('b')))).toBe(false);
  });
  it('compares positions when one of them names no image', () => {
    expect(same(contour(image('a')), contour({}, 0.008))).toBe(true);
    expect(same(contour(image('a')), contour({}, 0.05))).toBe(false);
    expect(same(contour({}), contour({}, 0, 0.01))).toBe(false);
    const [mr, ct] = ['mr', 'ct'].map((displaySetId) => ({ displaySetId }));
    expect(same(contour(mr), contour(ct))).toBe(true);
  });
  it('separates phases and frames of reference', () => {
    const phase = (n) => ({ dimensionGroupNumber: n });
    expect(same(contour(phase(1)), contour(phase(2)))).toBe(false);
    expect(same(contour(phase(1)), contour({}))).toBe(true);
    expect(
      same(contour({}), contour({ FrameOfReferenceUID: 'elsewhere' }))
    ).toBe(false);
  });
  it('joins a contour without an image only to a single slice that fits', () => {
    const group = (...items) =>
      groupBySlice(items, (item) => item).map((g) => g.length);
    const loose = contour({});
    expect(group(loose, contour(image('a')))).toEqual([2]);
    expect(
      group(loose, contour(image('a')), contour(image('b')), contour({}))
    ).toEqual([1, 1, 2]);
  });
});

describe.each([
  [2, 0.1],
  [2, 5],
  [2, 45],
  [3, 20],
])('contours with %d decimals, tilted by %d degrees', (digits, degrees) => {
  const circle = (radius, x, y) =>
    Array.from({ length: 48 }, (_, i) => {
      const angle = (2 * Math.PI * i) / 48;
      return [x + radius * Math.cos(angle), y + radius * Math.sin(angle)];
    });
  it.each([true, false])(
    'accept a hole and export (image references %s)',
    (referenced) => {
      for (let trial = 0; trial < 25; trial++) {
        stack = series({ degrees, first: trial * 7.137 - 60, step: 3 });
        const shape = circle(15 + trial, trial * 1.31, -trial * 2.17);
        const items = load(
          [0, 1].map((k) => ({
            points: shape.map((p) => round(digits)(stack.at(k, p))),
            ...(referenced && { referencedImageId: ids[k] }),
          })),
          referenced ? {} : { referencedImageIds: undefined }
        );
        const { polyline } = items[0].data.contour;
        if (referenced)
          for (const p of polyline) {
            const depth = p.reduce(
              (sum, v, i) => sum + (v - stack.origin(0)[i]) * stack.normal[i],
              0
            );
            expect(Math.abs(depth)).toBeLessThan(1e-5);
          }
        const hole = circle(5, trial * 1.31, -trial * 2.17).map((p) =>
          round(digits)(stack.at(0, p))
        );
        expect(
          annotation.get(items[0].annotationUID).contour.addHole(hole)
        ).toBeTruthy();
        expect(AnnotationToPointData.prepareContours(items)).toHaveLength(2);
        annotation.state.removeAllAnnotations();
        unload({ segmentationId: 'rt' });
        cache.removeGeometryLoadObject('rt');
      }
    }
  );
});

it('keeps the coordinates of an open contour, a marker and a bent ring', () => {
  const bent = box(0, 10).map(([x, y], i) => [x, y, i ? 1 : 1.3]);
  const near = box(0, 10).map(([x, y]) => [x, y, 1.004]);
  const contours = [
    { type: OPEN_PLANAR, points: near },
    { type: 'OPEN_NONPLANAR', points: near },
    { type: 'POINT', points: [[3, 4, 1.004]] },
    { points: bent },
    { points: near },
  ].map((item) => ({ ...item, referencedImageId: ids[1] }));
  const items = load(contours);
  const stored = items.map((item) => item.data.contour.polyline);
  expect(stored.slice(0, 4)).toEqual(contours.slice(0, 4).map((c) => c.points));
  expect(stored[4].map((p) => p[2])).toEqual(near.map(() => 1));
  // The geometry itself is the source of the import. It never changes.
  expect(cache.getGeometry('rt').data.contours[4].points).toEqual(near);
});

describe('contours in tenths of a millimetre on a tilted series', () => {
  const { CLOSEDPLANAR_XOR } = Enums.ContourType;
  const tenths = round(1);
  const ring = (radius, x = 0, y = 0) =>
    Array.from({ length: 24 }, (_, i) => {
      const angle = (2 * Math.PI * i) / 24;
      return [x + radius * Math.cos(angle), y + radius * Math.sin(angle)];
    });
  const on = (k, shape) => shape.map((p) => tenths(stack.at(k, p)));
  const along = (axis, p) => p.reduce((sum, v, i) => sum + v * axis[i], 0);
  const depths = ({ data }, k) =>
    data.contour.polyline.map(
      (p) => along(stack.normal, p) - along(stack.normal, stack.origin(k))
    );
  const farthest = (item, k) => Math.max(...depths(item, k).map(Math.abs));
  const imageOf = (item) => item.metadata.referencedImageId;
  let warn;
  beforeEach(() => {
    warn = jest
      .spyOn(utilities.logger.toolsLog.getLogger('importContourSets'), 'warn')
      .mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it.each([
    [1, true],
    [7, true],
    [7, false],
    [45, true],
    [45, false],
  ])(
    'move onto their slice along its normal alone, %d degrees, image named: %s',
    (degrees, named) => {
      for (let trial = 0; trial < 25; trial++) {
        stack = series({ degrees, first: trial * 7.137 - 60, step: 3 });
        const shapes = [ring(20 + trial, trial * 1.31), ring(1, -trial * 2.17)];
        const input = shapes.map((shape) => on(1, shape));
        // The file itself is off the slice by more than the usual tolerance.
        const items = load(
          input.map((points) => ({
            points,
            ...(named && { referencedImageId: ids[1] }),
          }))
        );
        expect(items.map(imageOf)).toEqual([ids[1], ids[1]]);
        items.forEach((item, i) => {
          expect(farthest(item, 1)).toBeLessThan(1e-5);
          item.data.contour.polyline.forEach((p, j) => {
            for (const axis of [stack.row, stack.column])
              expect(along(axis, p)).toBeCloseTo(along(axis, input[i][j]), 5);
            expect(
              Math.hypot(...p.map((v, c) => v - input[i][j][c]))
            ).toBeLessThan(0.089);
          });
        });
        const { contour } = annotation.get(items[0].annotationUID);
        expect(
          contour.addHole(ring(4, trial * 1.31).map((p) => stack.at(1, p)))
        ).toBeTruthy();
        expect(
          AnnotationToPointData.prepareContours(items).length
        ).toBeTruthy();
        annotation.state.removeAllAnnotations();
        unload({ segmentationId: 'rt' });
        cache.removeGeometryLoadObject('rt');
      }
      expect(warn).not.toHaveBeenCalled();
    }
  );

  it.each([true, false])(
    'combine with their holes, image named: %s',
    (named) => {
      stack = series({ degrees: 20, first: 12.345, step: 3 });
      const rings = [1, 2].flatMap((k) => [
        [k, ring(20)],
        [k, ring(8)],
        [k, ring(2)],
      ]);
      const items = load(
        rings.map(([k, shape]) => ({
          type: CLOSEDPLANAR_XOR,
          points: on(k, shape),
          ...(named && { referencedImageId: ids[k] }),
        }))
      );
      expect(
        items
          .map((item) => [imageOf(item), item.data.contour.holes?.length ?? 0])
          .sort()
      ).toEqual([
        [ids[1], 0],
        [ids[1], 1],
        [ids[2], 0],
        [ids[2], 1],
      ]);
      for (const item of items)
        expect(farthest(item, ids.indexOf(imageOf(item)))).toBeLessThan(1e-4);
    }
  );

  it('keep a hole without an image with the outer ring that names one', () => {
    stack = series({ degrees: 20, first: 12.345, step: 3 });
    const [item, ...others] = load(
      [
        { points: on(1, ring(20)), referencedImageId: ids[1] },
        { points: on(1, ring(3)) },
      ].map((c) => ({ ...c, type: CLOSEDPLANAR_XOR })),
      { referencedImageIds: [ids[0], ids[2], ids[1]] }
    );
    expect(others).toEqual([]);
    expect(item.data.contour.holes).toHaveLength(1);
    expect(imageOf(item)).toBe(ids[1]);
  });

  it('replace a wrong image by the only one that fits', () => {
    stack = series({ degrees: 20, first: 12.345, step: 3 });
    const [item] = load([
      { points: on(2, ring(20)), referencedImageId: ids[0] },
    ]);
    expect(imageOf(item)).toBe(ids[2]);
    expect(farthest(item, 2)).toBeLessThan(1e-5);
    expect(warn.mock.calls[0][0]).toMatch(/Corrected 1 /);
  });

  describe('keep their coordinates', () => {
    it.each([
      ['if the next slice is too close to tell', 0.12, (p) => tenths(p)],
      [
        'if rounding does not explain the distance',
        3,
        (p) => tenths(p.map((v, i) => v + 0.2 * stack.normal[i])),
      ],
      [
        'if they are not in tenths',
        3,
        (p) => p.map((v, i) => v + 0.05 * stack.normal[i]),
      ],
      [
        'if a vertex is bent',
        3,
        (p, j) =>
          tenths(p.map((v, i) => v + (j === 5 ? 0.3 : 0) * stack.normal[i])),
      ],
    ])('%s', (_, step, move) => {
      stack = series({ degrees: 20, first: 12.345, step });
      const points = ring(20).map((p, j) => move(stack.at(1, p), j));
      const [item] = load([{ points, referencedImageId: ids[1] }]);
      expect(imageOf(item)).toBe(ids[1]);
      const { polyline } = item.data.contour;
      const flat = polyline.map((p) => along(stack.normal, p));
      const spread = Math.max(...flat) - Math.min(...flat);
      // A flat contour is still put on its own plane, never on the slice.
      if (spread > 1e-4) expect(polyline).toEqual(points);
      else expect(Math.min(...depths(item, 1))).toBeGreaterThan(0.04);
      expect(warn.mock.calls[0][0]).toMatch(/Kept 1 unresolved/);
    });

    it('if they are open', () => {
      stack = series({ degrees: 20, first: 12.345, step: 3 });
      const points = on(1, ring(20));
      const items = load(
        [OPEN_PLANAR, 'OPEN_NONPLANAR'].map((type) => ({
          type,
          points,
          referencedImageId: ids[1],
        }))
      );
      for (const { data } of items)
        expect(data.contour.polyline).toEqual(points);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  it('do not give a marker an image that the file does not name', () => {
    stack = series({ degrees: 20, first: 12.345, step: 3 });
    const [point] = on(1, [[3, 4]]);
    const [marker] = load([{ type: 'POINT', points: [point] }]);
    expect(imageOf(marker)).toBeUndefined();
    expect(marker.data.contour.polyline).toEqual([point]);
  });

  it('move onto an axial slice whose position has more decimals', () => {
    stack = series({ first: -134.25, step: 0.625 });
    const [item] = load([
      { points: on(1, box(10, 50)), referencedImageId: ids[1] },
    ]);
    expect(item.data.contour.polyline).toEqual(
      box(10, 50).map(([x, y]) => [x, y, -133.625])
    );
    expect(warn).not.toHaveBeenCalled();
  });
});
