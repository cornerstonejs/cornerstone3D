import { eventTarget, utilities } from '@cornerstonejs/core';
import { annotation, display, Enums, setReadOnly } from '../src';
import { resetDisplay } from '../src/display';
import { createContourRegions } from '../src/utilities/contours/createContourRegions';
import { findContourBoundary } from '../src/utilities/contours/region';

const history = utilities.HistoryMemo.DefaultHistoryMemo;
const { state } = annotation;
const ring = (x = 0, y = x, size = 10, z = 0) => [
  [x, y, z],
  [x + size, y, z],
  [x + size, y + size, z],
  [x, y + size, z],
];
const inner = () => ring(1, 1, 2);
const viewport = {
  worldToCanvas: ([x, y]) => [x, y],
  canvasToWorld: ([x, y]) => [x, y, 0],
};
const record = (annotationUID = 'outer', polyline = ring()) => ({
  annotationUID,
  collectionId: 'default',
  metadata: {
    toolName: 'PlanarFreehandROI',
    FrameOfReferenceUID: 'frame',
    viewPlaneNormal: [0, 0, 1],
    displaySetId: 'scan',
    dimensionGroupNumber: 10,
  },
  data: { contour: { closed: true, polyline }, handles: { points: [] } },
});
const region = () => {
  const owner = record();
  state.addAnnotation(owner);
  return { owner, live: annotation.get(owner.annotationUID).contour };
};
afterEach(() => {
  resetDisplay();
  state.removeAllAnnotations();
  history.clear();
});

it('stores one region, assigns local hit IDs and invalidates stale hits', () => {
  const { live, owner } = region();
  const input = inner();
  const id = live.addHole(input);
  expect(id).toBeTruthy();
  input[0][0] = 15;
  expect(state.getAnnotations()).toEqual([owner]);
  expect(state.getAnnotation(id)).toBeUndefined();
  expect(annotation.get(id)).toBeUndefined();
  expect(display.inspect({ annotationUID: id })).toBeUndefined();
  expect(findContourBoundary(owner, viewport, [2, 1], 0.1)).toEqual({
    annotationUID: 'outer',
    holeId: id,
  });
  expect(findContourBoundary(owner, viewport, [2, 2], 0.1)).toBeUndefined();
  expect(findContourBoundary(owner, viewport, [0, 8], 0.1)).toEqual({
    annotationUID: 'outer',
  });
  expect(history.undo()).toBe(true);
  expect(live.fillHole(id)).toBe(false);
  expect(history.redo()).toBe(true);
  expect(owner.data.contour.holes[0].holeId).toBe(id);
  const copy = state.save();
  expect(state.restore(copy)).toBe(true);
  expect(live.fillHole(id)).toBe(false);
  expect(annotation.get('outer').contour.fillHole(id)).toBe(false);
  expect(annotation.get('outer').contour.addHole(ring(6, 6, 2))).toBeTruthy();
});

it.each([
  ['outside', ring(11, 11, 1)],
  ['touch', ring(0, 2, 2)],
  ['cross', ring(9, 4, 2)],
  ['off-plane', ring(2, 2, 2, 1)],
  [
    'degenerate',
    [
      [1, 1, 0],
      [1, 2, 0],
      [1, 3, 0],
    ],
  ],
  [
    'self-crossing',
    [
      [1, 1, 0],
      [4, 3, 0],
      [2, 4, 0],
      [4, 1, 0],
    ],
  ],
  [
    'non-finite',
    [
      [NaN, 1, 0],
      [3, 1, 0],
      [4, 3, 0],
    ],
  ],
  ['empty', []],
])('rejects a %s boundary without changing data or history', (_, points) => {
  const { owner, live } = region();
  expect(live.addHole(points)).toBe(false);
  expect(owner.data.contour.holes).toBeUndefined();
  expect(history.canUndo).toBe(false);
});
it('keeps the two interiors of a pinched mesh cut without moving the shared vertex', () => {
  const outer = record();
  const vertex = [4, 4, 0];
  const lobes = record('lobes', [
    vertex,
    [2, 5, 0],
    [2, 3, 0],
    vertex,
    [6, 3, 0],
    [6, 5, 0],
  ]);
  const [result] = createContourRegions([outer, lobes]);
  expect(result.data.contour.holes).toHaveLength(2);
  for (const { polyline } of result.data.contour.holes) {
    expect(polyline).toContainEqual(vertex);
    expect(polyline).toHaveLength(3);
  }
  state.addAnnotation(result);
  expect(state.getAllAnnotations()).toEqual([result]);
  expect(state.restore(state.save())).toBe(true);
});

it('imports an outer loop and a tangent void without rounding or dropping the void', () => {
  const cut = record('outer', ring());
  const inner = record('touch', [
    [0, 0, 0],
    [2, 1, 0],
    [1, 2, 0],
  ]);
  const [region] = createContourRegions([cut, inner]);
  expect(region.data.contour.holes).toHaveLength(1);
  expect(region.data.contour.holes[0].polyline).toContainEqual([0, 0, 0]);
  state.addAnnotation(region);
  const contour = annotation.get(region.annotationUID).contour;
  expect(contour.addHole(ring(4, 4, 1))).toBeTruthy();
  expect(contour.addHole(ring(5, 5, 1))).toBe(false);
  expect(region.data.contour.holes).toHaveLength(2);
});

it.each([0, 1, 2, 3])(
  'keeps two holes in an outline that starts at corner %i',
  (start) => {
    const turn = (points) => [
      ...points.slice(start),
      ...points.slice(0, start),
    ];
    const owner = record('outer', turn(ring()));
    state.addAnnotation(owner);
    const { contour } = annotation.get('outer');
    expect(contour.addHole(turn(ring(1, 4, 2)))).toBeTruthy();
    expect(contour.addHole(turn(ring(6, 4, 2)))).toBeTruthy();
    expect(contour.addHole(turn(ring(12, 4, 2)))).toBe(false);
    expect(owner.data.contour.holes).toHaveLength(2);
  }
);

it('still rejects a direct hole touching the edge of a sibling', () => {
  const { live } = region();
  expect(live.addHole(ring(1, 1, 2))).toBeTruthy();
  expect(live.addHole(ring(3, 3, 1))).toBe(false);
});

it('rejects shared edges and nested interiors even for imported boundaries', () => {
  for (const second of [
    ring(3, 1, 2),
    [
      [1, 1, 0],
      [1.5, 2, 0],
      [2, 1.5, 0],
    ],
  ]) {
    const owner = record();
    owner.data.contour.holes = [
      { polyline: ring(1, 1, 2) },
      { polyline: second },
    ];
    expect(() => state.addAnnotation(owner)).toThrow(/holes/);
    expect(state.getAllAnnotations()).toHaveLength(0);
  }
});

it('rejects a shortcut across a concavity even when every vertex is inside', () => {
  const owner = record(
    'u',
    [
      [0, 0],
      [8, 0],
      [8, 8],
      [5, 8],
      [5, 2],
      [3, 2],
      [3, 8],
      [0, 8],
    ].map((p) => [...p, 0])
  );
  state.addAnnotation(owner);
  expect(
    annotation.get('u').contour.addHole([
      [1, 1, 0],
      [7, 7, 0],
      [1, 7, 0],
    ])
  ).toBe(false);
  expect(history.canUndo).toBe(false);
});

it('rejects open, overlapping, nested and locked cuts and keeps labels on replay', () => {
  const { owner, live } = region();
  owner.data.contour.closed = false;
  expect(live.addHole(inner())).toBe(false);
  owner.data.contour.closed = true;
  const id = live.addHole(inner());
  expect(live.addHole(ring(2, 2, 2))).toBe(false);
  expect(live.addHole(ring(1.25, 1.25, 1))).toBe(false);
  expect(live.addHole(ring(0.5, 0.5, 5))).toBe(false);
  setReadOnly({ annotationUID: 'outer' }, true);
  expect(live.fillHole(id)).toBe(false);
  expect(history.undo()).toBe(false);
  setReadOnly({ annotationUID: 'outer' }, false);
  owner.data.label = 'second';
  expect(history.undo()).toBe(true);
  expect(owner.data.label).toBe('second');
  expect(history.canUndo).toBe(false);
});

it('copies geometry once under fresh IDs, including controls, and deletes the whole region', () => {
  const owner = record();
  owner.data.contour.holes = [
    {
      polyline: inner(),
      handles: { points: inner() },
      spline: { type: 'Linear', resolution: 9 },
    },
  ];
  state.addAnnotation(owner);
  const [uid] = state.copyAnnotations(['outer'], { collectionId: 'reader' });
  const hole = state.getAnnotation(uid).data.contour.holes[0];
  expect(hole.holeId).not.toBe(owner.data.contour.holes[0].holeId);
  hole.handles.points[0][0] = 21;
  expect(owner.data.contour.holes[0].handles.points[0][0]).toBe(1);
  expect(state.removeAnnotation('outer', { recordHistory: true })).toBe(true);
  expect(state.getAllAnnotations()).toHaveLength(1);
  expect(history.undo()).toBe(true);
  expect(
    state.getAnnotation('outer').data.contour.holes[0].spline.resolution
  ).toBe(9);
});

function family() {
  const owner = record();
  const cut = record('cut', inner());
  const other = record('other', ring(6, 5, 2));
  cut.data.handles.points = inner();
  cut.data.spline = { type: 'BSpline', resolution: 13, instance: {} };
  owner.childAnnotationUIDs = ['other', 'cut'];
  cut.parentAnnotationUID = 'outer';
  return { owner, cut, other };
}
it.each(['parent', 'child', 'both'])(
  'converts %s links, including child-first import, in one undo step',
  (direction) => {
    const { owner, cut, other } = family();
    if (direction === 'child') {
      delete owner.childAnnotationUIDs;
      other.parentAnnotationUID = 'outer';
    }
    if (direction === 'parent') delete cut.parentAnnotationUID;
    const input = [other, cut, owner];
    const { annotationUIDs, holes } = state.importLegacyAnnotations(input, {
      recordHistory: true,
    });
    expect(annotationUIDs).toEqual(['outer']);
    const stored = state.getAnnotation('outer');
    const rings = stored.data.contour.holes;
    expect(rings.map((h) => h.polyline)).toEqual([
      other.data.contour.polyline,
      inner(),
    ]);
    expect(rings[1].handles.points).toEqual(inner());
    expect(rings[1].spline).toEqual({ type: 'BSpline', resolution: 13 });
    expect(holes.get('cut')).toEqual({
      annotationUID: 'outer',
      holeId: rings[1].holeId,
    });
    expect(state.getAnnotation('cut')).toBeUndefined();
    expect(stored.childAnnotationUIDs).toBeUndefined();
    expect(state.save().records).toHaveLength(1);
    expect(history.undo()).toBe(true);
    expect(state.getAllAnnotations()).toHaveLength(0);
    expect(history.redo()).toBe(true);
    expect(state.getAnnotation('outer')).toBe(stored);
  }
);

it.each([
  ['cycle', ({ owner }) => (owner.parentAnnotationUID = 'cut')],
  ['missing', ({ owner }) => owner.childAnnotationUIDs.push('absent')],
  ['conflict', ({ cut }) => (cut.parentAnnotationUID = 'other')],
  ['duplicate', ({ owner }) => owner.childAnnotationUIDs.push('cut')],
  ['locked', ({ cut }) => (cut.isLocked = true)],
  ['label', ({ cut }) => (cut.data.label = 'independent')],
  ['collection', ({ cut }) => (cut.collectionId = 'reader')],
  ['frame', ({ cut }) => (cut.metadata.FrameOfReferenceUID = 'foreign')],
  ['source', ({ cut }) => (cut.metadata.displaySetId = 'other')],
  ['plane', ({ cut }) => (cut.data.contour.polyline = ring(1, 1, 2, 1))],
  ['phase', ({ cut }) => (cut.metadata.dimensionGroupNumber = 20)],
  [
    'segment',
    ({ cut }) =>
      (cut.data.segmentation = { segmentationId: 'mask', segmentIndex: 1 }),
  ],
  [
    'invalid boundary',
    ({ cut }) => (cut.data.contour.polyline = ring(10, 10, 3)),
  ],
])('refuses %s before committing any part of an import', (_, change) => {
  const group = family();
  change(group);
  const events = jest.fn();
  const names = [
    Enums.Events.ANNOTATION_ADDED,
    Enums.Events.ANNOTATIONS_ADDED,
  ].filter(Boolean);
  names.forEach((name) => eventTarget.addEventListener(name, events));
  try {
    const input = [record('unrelated'), ...Object.values(group)];
    expect(() =>
      state.importLegacyAnnotations(input, { recordHistory: true })
    ).toThrow();
    expect(state.getAllAnnotations()).toHaveLength(0);
    expect(history.canUndo).toBe(false);
    expect(events).not.toHaveBeenCalled();
    expect(group.owner.data.contour.holes).toBeUndefined();
  } finally {
    names.forEach((name) => eventTarget.removeEventListener(name, events));
  }
});
it('never adopts a stored record as an imported hole, even on a matching plane', () => {
  const { owner, cut, other } = family();
  delete cut.parentAnnotationUID;
  state.addAnnotation(cut);
  expect(() => state.importLegacyAnnotations([owner, other])).toThrow();
  expect(() => state.addAnnotation(owner)).toThrow('importLegacyAnnotations');
  expect(state.getAllAnnotations()).toEqual([cut]);
});
