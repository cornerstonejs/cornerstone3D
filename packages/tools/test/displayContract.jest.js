import { context } from '../src';
import {
  displaySetRegistry,
  utilities,
  eventTarget,
  Enums as CoreEnums,
} from '@cornerstonejs/core';
import {
  display,
  annotation,
  batch,
  collections,
  segmentation,
  setReadOnly,
  unload,
  Enums,
} from '../src';
import { resetDisplay, releaseDisplay } from '../src/display';
import { initializeScope } from '../src/display/settings';
import { state } from '../src/store/state';

const store = annotation.state;
const history = utilities.HistoryMemo.DefaultHistoryMemo;
const a = { annotationUID: 'a' },
  b = { annotationUID: 'b' };
const mask = { segmentationId: 'liver' },
  area = { ...mask, segmentIndex: 2 };
const frame = 'frame';
function pane(id, sets = ['CT'], phase = 10) {
  return {
    id,
    type: 'planar',
    renderingEngineId: 'engine',
    element: document.createElement('div'),
    getFrameOfReferenceUID: () => frame,
    getViewReference: () => ({
      FrameOfReferenceUID: frame,
      displaySetId: sets[0],
      dimensionGroupNumber: phase,
    }),
    getViewState: () => ({ dimensionGroupNumber: phase }),
    getDisplaySets: () => sets.map((displaySetId) => ({ displaySetId })),
  };
}
function record(
  annotationUID,
  displaySetId = 'CT',
  reviewer = 'alice',
  toolName = 'Length'
) {
  return {
    annotationUID,
    metadata: {
      FrameOfReferenceUID: frame,
      displaySetId,
      toolName,
      dimensionGroupNumber: 10,
    },
    data: {
      reviewer,
      handles: {
        points: [
          [1, 0, 0],
          [5, 1, 0],
        ],
      },
    },
  };
}
function addMask(overrides = {}) {
  segmentation.addSegmentations([
    {
      ...mask,
      activeSegmentIndex: 2,
      segments: { 1: { label: 'Vessel' }, 2: { label: 'Lesion' } },
      source: { FrameOfReferenceUID: frame, displaySetId: 'CT' },
      representation: { type: 'Labelmap', data: { imageIds: [] } },
      ...overrides,
    },
  ]);
}
let axial, other, left, right;
beforeEach(() => {
  for (const id of ['CT', 'PET', 'SCOUT'])
    displaySetRegistry.add(id, { imageIds: [id + '-1'] });
  axial = pane('left');
  other = pane('right', ['PET']);
  left = context.forViewport(axial);
  right = context.forViewport(other);
});
afterEach(() => {
  resetDisplay();
  displaySetRegistry.clear();
});

it('refreshes measurements on image load without dirtying the segmentation boundary', () => {
  addMask({
    representation: { type: 'Contour', data: { annotationUIDsMap: new Map() } },
  });
  const measurement = record('a');
  const outline = record(
    'outer',
    'CT',
    'alice',
    'PlanarFreehandContourSegmentationTool'
  );
  outline.data.contour = {
    closed: true,
    polyline: [
      [0, 0, 0],
      [0, 4, 0],
      [4, 0, 0],
    ],
  };
  outline.data.segmentation = area;
  store.addAnnotations([measurement, outline]);
  measurement.invalidated = outline.invalidated = false;
  utilities.triggerEvent(eventTarget, CoreEnums.Events.IMAGE_VOLUME_MODIFIED, {
    FrameOfReferenceUID: frame,
  });
  expect(measurement.invalidated).toBe(true);
  expect(outline.invalidated).toBe(false);
  store.invalidateAnnotation(outline);
  expect(outline.invalidated).toBe(true);
});

it('rejects lossy settings without widening a saved scope', () => {
  const previous = left.snapshot();
  expect(() =>
    left.scope.configure({ annotation: new Map([['displaySet', 'same']]) })
  ).toThrow(/JSON/);
  expect(() => left.restore({ collections: new Set(['default']) })).toThrow(
    /JSON/
  );
  expect(left.snapshot()).toEqual(previous);
});

it('keeps all matching records regardless of pane and preflights the complete clear', () => {
  store.addAnnotations([
    record('ct'),
    record('b', 'PET'),
    record('hidden', 'PET'),
  ]);
  annotation.get('hidden').display.forViewport(other).setVisible(false);
  const query = { toolName: 'Length', FrameOfReferenceUID: frame };
  expect(store.getAnnotations(query)).toHaveLength(3);
  expect(right.list('annotation').filter((row) => row.visible)).toHaveLength(1);
  expect(store.getNumberOfAnnotations).toBeUndefined();
  expect(() => store.getAnnotations('Length', other.element)).toThrow();
  expect(() => store.removeAnnotations('Length', other.element)).toThrow();
  expect(() => store.removeAnnotations(query, other.element)).toThrow();
  expect(store.removeAnnotations(query, { viewport: other })).toBe(false);
  expect(store.getAnnotations(query)).toHaveLength(3);
  right.scope.configure({ annotation: { dimensionGroup: 'same' } });
  expect(store.removeAnnotations(query, { viewport: other })).toBe(true);
  expect(store.getAnnotations(query)).toHaveLength(0);
});

it('keeps transient guides out of data queries, snapshots and user clears', () => {
  state.tools.Guide = { toolClass: { annotationKind: 'toolState' } };
  try {
    const guide = record('guide', 'CT', 'alice', 'Guide');
    store.addAnnotation(guide);
    store.addAnnotation(record('a'));
    annotation.get(a.annotationUID).display.setVisible(false);
    expect(store.getAnnotations({}).map((row) => row.annotationUID)).toEqual([
      'a',
    ]);
    expect(store.getAnnotations({ toolName: 'Guide' })).toEqual([]);
    expect(store.getAllAnnotations()).toHaveLength(1);
    expect(store.save().records).toHaveLength(1);
    expect(store.save({ toolName: 'Guide' }).records).toEqual([]);
    expect(store.removeAnnotations({ toolName: 'Guide' })).toBe(false);
    expect(store.removeAnnotations({})).toBe(true);
    expect(store.getAnnotation('guide')).toBe(guide);
    expect(store.removeAnnotation('guide')).toBe(true);
  } finally {
    delete state.tools.Guide;
  }
});

it('resolves startup rules by value, preserves per-pane choices and restores them under new defaults', () => {
  const sourceOnly = { default: { displaySet: 'same' } };
  initializeScope(sourceOnly);
  sourceOnly.default.displaySet = 'typo';
  const paneA = context.forViewport(pane('pet', ['PET']));
  store.addAnnotation(record('a'));
  addMask();
  expect(paneA.inspect(a).eligible).toBe(false);
  expect(paneA.inspect(area).eligible).toBe(false);
  paneA.scope.configure({ annotation: { dimensionGroup: 'same' } });
  const saved = JSON.parse(JSON.stringify(paneA.snapshot()));
  expect(saved.scope).toEqual({
    segmentation: { displaySet: 'same' },
    annotation: { dimensionGroup: 'same' },
  });
  expect(paneA.inspect(a).eligible).toBe(true);
  const peer = context.forViewport(pane('pet2', ['PET']));
  expect(peer.inspect(a).eligible).toBe(false);
  initializeScope();
  const fresh = context.forViewport(pane('pet3', ['PET']));
  expect(fresh.inspect(mask).eligible).toBe(true);
  fresh.restore(saved);
  expect(fresh.inspect(mask).eligible).toBe(false);
  expect(fresh.inspect(a).eligible).toBe(true);
  fresh.scope.configure({ default: {}, annotation: { displaySet: 'same' } });
  expect(fresh.inspect(mask).eligible).toBe(true);
  expect(fresh.inspect(a).eligible).toBe(false);
});

it('binds an empty contour segmentation to its first geometry and refuses mixed frames atomically', () => {
  addMask({ source: undefined, representation: { type: 'Contour' } });
  other.getFrameOfReferenceUID = () => 'unrelated';
  const contour = (uid, frameId) => {
    const item = record(
      uid,
      'CT',
      'alice',
      'PlanarFreehandContourSegmentationTool'
    );
    item.metadata.FrameOfReferenceUID = frameId;
    item.data.contour = {
      closed: true,
      polyline: [
        [0, 0, 0],
        [0, 2, 0],
        [1, 0, 0],
      ],
    };
    item.data.segmentation = area;
    return item;
  };
  const foreign = contour('b', 'unrelated');
  expect(() => store.addAnnotations([contour('a', frame), foreign])).toThrow(
    /frame of reference/
  );
  expect(segmentation.state.getSegmentation('liver').source).toBeUndefined();
  expect(store.getAnnotation('a')).toBeUndefined();
  store.addAnnotation(contour('a', frame));
  expect(left.inspect(mask).eligible).toBe(true);
  expect(right.inspect(mask)).toMatchObject({
    eligible: false,
    reason: 'frameOfReference',
  });
  expect(() => store.addAnnotation(foreign)).toThrow(/frame of reference/);
  expect(store.getAnnotation('b')).toBeUndefined();
});

it('refuses a drag before any point in a protected annotation family moves', () => {
  const parent = record('a'),
    child = record('b');
  store.addAnnotation(parent);
  store.addAnnotation(child);
  expect(store.addChildAnnotation(parent, child)).toBe(true);
  annotation.get('b').lock();
  history.clear();
  expect(left.check('edit', a)).toMatchObject({
    allowed: false,
    reason: 'locked',
  });
  const tool = new (require('../src').LengthTool)();
  tool.editData = {
    annotation: parent,
    viewportsToRender: [axial],
    movingTextBox: false,
    newAnnotation: false,
  };
  const before = utilities.deepClone(parent.data.handles.points);
  for (let i = 0; i < 2; i++)
    tool._dragCallback({
      detail: { element: axial.element, deltaPoints: { world: [1, 0, 0] } },
    });
  expect(parent.data.handles.points).toEqual(before);
  expect(history.canUndo).toBe(false);
});

it('clears an explicitly removed active mask without selecting anything when it returns', () => {
  addMask();
  addMask({ segmentationId: 'other' });
  const other = context.forViewport(pane('peer'));
  other.configure({ activeSegmentationId: 'liver' });
  left.configure({ activeSegmentationId: 'liver' });
  left.scope.exclude(area);
  expect(left.activeSegmentationId).toBe('liver');
  left.scope.exclude(mask);
  const removed = left.snapshot();
  expect(removed.activeSegmentationId).toBeUndefined();
  left.scope.reset(mask);
  expect(left.inspect(mask).eligible).toBe(true);
  expect(left.inspect(area).eligible).toBe(false);
  expect(left.activeSegmentationId).toBeUndefined();
  expect(other.activeSegmentationId).toBe('liver');
  left.restore(removed);
  left.scope.reset();
  expect(left.inspect(area).eligible).toBe(true);
  expect(left.activeSegmentationId).toBeUndefined();
});

it('applies removals to the incoming presentation and keeps eyes, peer panes and other rules independent', () => {
  addMask();
  addMask({ segmentationId: 'other' });
  store.addAnnotation(record('a'));
  const peer = context.forViewport(pane('peer'));
  const selection = segmentation.get('liver');
  selection.display.forViewport(axial).setVisible(false);
  expect(left.list('segmentation')).toHaveLength(2);
  selection.display.forViewport(axial).resetVisibility();
  const refresh = jest.fn(),
    stop = left.subscribe(refresh);
  const first = { ...mask };
  batch(() => {
    left.scope.exclude(first);
    left.scope.exclude(a);
    left.scope.exclude(mask);
    left.configure({ activeSegmentationId: 'liver' });
  });
  first.segmentationId = 'other';
  const saved = JSON.parse(JSON.stringify(left.snapshot()));
  expect(saved.scope.exclude).toEqual([mask, a]);
  expect(left.scope.get().exclude).toEqual([mask, a]);
  expect(left.list('segmentation').map((r) => r.target.segmentationId)).toEqual(
    ['other']
  );
  expect(left.list('annotation')).toHaveLength(0);
  expect(left.inspect(area)).toMatchObject({
    scopeKey: 'exclude',
    eligible: false,
    eye: true,
  });
  expect(left.check('paint', area)).toMatchObject({
    allowed: false,
    reason: 'scope',
  });
  expect(left.activeSegmentationId).toBeUndefined();
  expect(peer.inspect(area).visible).toBe(true);
  expect(peer.inspect(a).visible).toBe(true);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(left.scope.exclude(a)).toBe(false);
  expect(refresh).toHaveBeenCalledTimes(1);
  // The app chooses the incoming presentation. Here PET starts afresh.
  axial.getDisplaySets = () => [{ displaySetId: 'PET' }];
  axial.getViewReference = pane('left', ['PET']).getViewReference;
  batch(() => {
    left.scope.reset();
    left.configure({ activeSegmentationId: undefined });
  });
  expect(left.inspect(mask).visible).toBe(true);
  expect(left.inspect(a)).toMatchObject({
    scopeKey: 'displaySet',
    eligible: false,
  });
  axial.getDisplaySets = () => [
    { displaySetId: 'CT' },
    { displaySetId: 'PET' },
  ];
  axial.getViewReference = pane('left').getViewReference;
  left.restore(saved);
  expect(left.inspect(area).eligible).toBe(false);
  left.scope.reset(mask);
  expect(left.inspect(area).visible).toBe(true);
  expect(left.inspect(a).eligible).toBe(false);
  expect(() => left.scope.exclude({ collectionId: 'default' })).toThrow();
  expect(() => left.scope.configure({ exclude: [mask] })).toThrow(
    /scope\.exclude/
  );
  expect(history.canUndo).toBe(false);
  segmentation.removeSegmentation('liver');
  addMask();
  left.restore(saved);
  expect(left.inspect(mask).eligible).toBe(true);
  expect(left.activeSegmentationId).toBeUndefined();
  stop();
});

it.each(['source', 'comparator', 'record'])(
  'fails closed for an exception from a %s rule and retries healthy rows',
  (kind) => {
    store.addAnnotation(record('a'));
    let fail = true;
    const invoke = () => {
      if (fail) throw new Error('offline');
      return true;
    };
    const rule =
      kind === 'source'
        ? invoke
        : kind === 'comparator'
          ? { matches: invoke }
          : { annotation: invoke };
    const report = jest.spyOn(console, 'error').mockImplementation(() => {});
    const unregister = display.addScopeKey('reviewed', rule);
    try {
      left.scope.configure(
        kind === 'record'
          ? { where: { reviewed: true } }
          : { annotation: { reviewed: 'same' } }
      );
      expect(left.inspect(a)).toMatchObject({
        eligible: false,
        scopeKey: 'reviewed',
      });
      expect(left.check('edit', a).allowed).toBe(false);
      expect(report).toHaveBeenCalledTimes(1);
      fail = false;
      expect(left.inspect(a).eligible).toBe(true);
    } finally {
      unregister();
      report.mockRestore();
    }
  }
);

it('releases the SVG scheduler and draws peers after a tool throws', () => {
  const {
    annotationRenderingEngine: engine,
  } = require('../src/stateManagement/annotation/AnnotationRenderingEngine');
  const report = jest.spyOn(console, 'error').mockImplementation(() => {});
  const draw = jest
    .spyOn(engine, '_triggerRender')
    .mockImplementationOnce(() => {
      throw new Error('broken tool');
    })
    .mockImplementation(() => {});
  try {
    for (const v of [axial, other]) engine.addViewportElement(v.id, v.element);
    engine._setAllViewportsToBeRenderedNextFrame();
    expect(draw).toHaveBeenCalledWith(other.element);
    expect(report).toHaveBeenCalledTimes(1);
    expect(engine._animationFrameSet).toBe(false);
    engine._setAllViewportsToBeRenderedNextFrame();
    expect(draw).toHaveBeenCalledTimes(4);
  } finally {
    for (const v of [axial, other])
      engine.removeViewportElement(v.id, v.element);
    report.mockRestore();
    draw.mockRestore();
  }
});

it('requires one source for the study and geometry tests, validates settings, and fails closed', () => {
  const stop = display.addScopeKey(
    'study',
    ({ displaySetId }) => ({ CT: 1, PET: 2, SCOUT: 1 })[displaySetId]
  );
  display.addScopeKey('coverage', {
    validate: (minimum) =>
      typeof minimum === 'number' && minimum >= 0 && minimum <= 1,
    matches: ({ target }, minimum) =>
      ({ PET: 0.95, SCOUT: 0.2, CT: 1 })[target.displaySetId] >= minimum,
  });
  const fusion = context.forViewport(pane('fusion', ['SCOUT', 'PET']));
  fusion.scope.configure({ annotation: { study: 'same', coverage: 0.8 } });
  store.addAnnotation(record('a'));
  expect(fusion.inspect(a)).toMatchObject({
    reason: 'scope',
    eligible: false,
    scopeKey: 'coverage',
  });
  const saved = fusion.snapshot();
  expect(() => fusion.scope.configure({ default: { coverage: 7 } })).toThrow();
  expect(() => fusion.scope.configure({ where: { study: 'x' } })).toThrow();
  expect(fusion.snapshot()).toEqual(saved);
  fusion.scope.configure({ annotation: { study: 'same' } });
  expect(fusion.inspect(a).eligible).toBe(true);
  stop();
  expect(fusion.inspect(a)).toMatchObject({
    eligible: false,
    scopeKey: 'study',
  });
  expect(() => left.restore(saved)).toThrow();
});

it('filters records in one pass, keeps phases independent and applies owner rules to descendants', () => {
  const accepts = jest.fn((item, label) => item.label === label);
  display.addScopeKey('organ', { segment: accepts });
  display.addScopeKey('data', { segmentation: (_, yes) => yes });
  display.addScopeKey('reader', {
    annotation: (item, reader) => item.data.reviewer === reader,
  });
  store.addAnnotations([record('a'), record('b', 'CT', 'bob')]);
  addMask();
  const choices = { where: { organ: 'Lesion', reader: 'alice' } };
  left.scope.configure(choices);
  expect(left.inspect(b).scopeKey).toBe('reader');
  expect(left.list('segment').map((row) => row.target)).toEqual([area]);
  expect(accepts).toHaveBeenCalledTimes(2);
  left.scope.configure({ where: { data: false } });
  expect(left.inspect(area).scopeKey).toBe('data');
  expect(left.check('paint', area)).toMatchObject({
    allowed: false,
    scopeKey: 'data',
  });
  const later = context.forViewport(pane('later', ['CT'], 20));
  later.scope.configure(choices);
  expect(later.inspect(a)).toMatchObject({
    eligible: false,
    scopeKey: 'dimensionGroup',
  });
  left.scope.configure({ where: { reader: null } });
  expect(left.inspect(b).eligible).toBe(true);
  expect(left.inspect(area).eligible).toBe(false);
  left.scope.configure({ where: null });
  expect(left.inspect(area).eligible).toBe(true);
});

it('checks native surfaces with the same source and segment rules including a true frame mismatch', () => {
  addMask({
    representation: { type: 'Surface', data: { geometryIds: new Map() } },
  });
  right.scope.configure({ segmentation: { displaySet: 'same' } });
  expect(right.inspect(mask)).toMatchObject({
    eligible: false,
    scopeKey: 'displaySet',
  });
  right.scope.configure({ segmentation: {} });
  expect(right.inspect(mask).eligible).toBe(true);
  unload(mask);
  addMask({
    source: { FrameOfReferenceUID: 'alien' },
    representation: { type: 'Surface', data: { geometryIds: new Map() } },
  });
  expect(right.inspect(mask)).toMatchObject({
    reason: 'frameOfReference',
    eligible: false,
  });
});

it('retains editing destination, selection and ancestor choices while a pane is view-only', () => {
  addMask();
  store.addAnnotation(record('a'));
  left.configure({ activeSegmentationId: mask.segmentationId, editing: false });
  expect(left.drawTo).toBe('default');
  expect(left.activeSegmentationId).toBe('liver');
  expect(left.collections).toEqual({ default: 'edit' });
  for (const [action, target] of [
    ['create'],
    ['edit', a],
    ['delete', a],
    ['lock', mask],
    ['paint', area],
    ['addContour', area],
  ]) {
    expect(left.check(action, target)).toEqual({
      allowed: false,
      reason: 'editingDisabled',
    });
  }
  expect(store.addAnnotation(record('b'), { viewport: axial })).toBeUndefined();
  expect(
    batch(() => annotation.get('a').lock(), { viewport: axial })
  ).toMatchObject({ ok: false, reason: 'editingDisabled' });
  expect(left.inspect(a).visible).toBe(true);
  left.configure({ editing: true });
  const liver = segmentation.get('liver'),
    child = liver.segment(2);
  expect(liver.lock()).toBe(true);
  expect(child.isLocked).toBe(true);
  expect(left.check('lock', area)).toMatchObject({ reason: 'locked' });
  expect(child.unlock()).toBe(false);
  expect(liver.unlock()).toBe(true);
  expect(child.isLocked).toBe(false);
});

it('commits settings across panes once, publishes final state, and leaves redo untouched', () => {
  store.addAnnotation(record('a'));
  annotation.get('a').lock();
  history.undo();
  const before = left.snapshot();
  const order = [];
  const clean = [left, right].map((view) =>
    view.subscribe(() =>
      order.push([left.inspect(a).eye, right.inspect(a).eye])
    )
  );
  try {
    const publish = batch(() => {
      annotation
        .get(a.annotationUID)
        .display.forViewport(axial)
        .setVisible(false);
      annotation
        .get(a.annotationUID)
        .display.forViewport(axial)
        .setStyle({ color: 'green' });
      annotation
        .get(a.annotationUID)
        .display.forViewport(other)
        .setVisible(false);
      right.configure({ editing: false });
      expect(left.snapshot()).toEqual(before);
    });
    expect(publish).toEqual({ ok: true, changed: true });
    expect(order).toEqual([
      [false, false],
      [false, false],
    ]);
    expect(
      batch(() => {
        annotation
          .get(a.annotationUID)
          .display.forViewport(axial)
          .setVisible(true);
        annotation
          .get(a.annotationUID)
          .display.forViewport(axial)
          .setVisible(false);
      })
    ).toEqual({ ok: true, changed: false });
    expect(order).toHaveLength(2);
    expect(history.redo()).toBe(true);
    expect(left.inspect(a)).toMatchObject({ locked: true, eye: false });
  } finally {
    for (const stop of clean) stop();
  }
});

it('rejects invalid styles, illegal writes, nested, mixed, asynchronous and abandoned batches', () => {
  store.addAnnotation(record('a'));
  const initial = left.snapshot();
  for (const callback of [
    () => {
      annotation
        .get(a.annotationUID)
        .display.forViewport(axial)
        .setVisible(false);
      annotation
        .get(a.annotationUID)
        .display.forViewport(other)
        .setStyle({ fillAlpha: 0.5 });
    },
    () => {
      annotation
        .get(a.annotationUID)
        .display.forViewport(axial)
        .setVisible(false);
      right.setDefaultStyle('Surface', { fillAlpha: 1 });
    },
    () => {
      annotation
        .get(a.annotationUID)
        .display.forViewport(axial)
        .setVisible(false);
      throw new Error('cancel');
    },
    () => {
      annotation
        .get(a.annotationUID)
        .display.forViewport(axial)
        .setVisible(false);
      annotation.get('a').lock();
    },
    () => {
      annotation.get('a').lock();
      annotation
        .get(a.annotationUID)
        .display.forViewport(axial)
        .setVisible(false);
    },
    () => {
      annotation
        .get(a.annotationUID)
        .display.forViewport(axial)
        .setVisible(false);
      batch(() => {});
    },
    () => {
      annotation
        .get(a.annotationUID)
        .display.forViewport(axial)
        .setVisible(false);
      unload(a);
    },
    () => {
      annotation
        .get(a.annotationUID)
        .display.forViewport(axial)
        .setVisible(false);
      store.removeAnnotation('a');
    },
    () => {
      annotation
        .get(a.annotationUID)
        .display.forViewport(axial)
        .setVisible(false);
      setReadOnly(a, true);
    },
    () => {
      annotation
        .get(a.annotationUID)
        .display.forViewport(axial)
        .setVisible(false);
      store.updateAnnotationData('a', { label: 'test' });
    },
    () => {
      annotation
        .get(a.annotationUID)
        .display.forViewport(axial)
        .setVisible(false);
      return Promise.resolve();
    },
    async () =>
      annotation
        .get(a.annotationUID)
        .display.forViewport(axial)
        .setVisible(false),
  ])
    expect(() => batch(callback)).toThrow();
  expect(() =>
    left.restore({
      ...initial,
      overrides: [{ target: a, style: { fillAlpha: 0.5 } }],
    })
  ).toThrow();
  expect(() => left.configure({ styles: {} })).toThrow();
  expect(() => left.configure({ collections: null })).toThrow();
  expect(() =>
    left.configure({ collections: { default: 'hidden' } })
  ).toThrow();
  expect(() => left.scope.configure({ annotation: ['displaySet'] })).toThrow();
  expect(() =>
    left.scope.configure({ annotation: { displaySet: true } })
  ).toThrow();
  expect(left.snapshot()).toEqual(initial);
  expect(store.getAnnotation('a').data.label).toBeUndefined();
  expect(left.inspect(a)).toMatchObject({
    eye: true,
    locked: false,
    readOnly: false,
  });
  expect(history.canUndo).toBe(false);
  expect(
    batch(() => {
      annotation
        .get(a.annotationUID)
        .display.forViewport(axial)
        .setVisible(false);
      annotation
        .get(a.annotationUID)
        .display.forViewport(other)
        .setVisible(false);
      releaseDisplay(other);
    })
  ).toMatchObject({ ok: false });
  expect(left.snapshot()).toEqual(initial);
});

it('resolves stale destinations explicitly and never leaks a reader excluded from the map', () => {
  left.configure({ collections: { A: 'edit', B: 'edit' }, drawTo: 'B' });
  right.configure({ collections: { A: 'edit' } });
  store.addAnnotation(record('a'), { viewport: axial });
  expect(left.inspect(a).collectionId).toBe('B');
  expect(right.inspect(a).eligible).toBe(false);
  left.configure({ collections: { A: 'edit' } });
  expect(left.drawTo).toBeUndefined();
  expect(store.addAnnotation(record('b'), { viewport: axial })).toBeUndefined();
  left.configure({ collections: { '*': 'view', A: 'edit' }, drawTo: 'A' });
  expect(left.inspect(a).mode).toBe('view');
  expect(store.addAnnotation(record('b'), { viewport: axial })).toBe('b');
  left.configure({ collections: {} });
  expect(left.list()).toEqual([]);
});

it('keeps explicit true before import and validates restored target styles', () => {
  store.addAnnotations(
    [
      { ...record('a'), isVisible: false },
      { ...record('b'), isVisible: false },
    ],
    { visible: true }
  );
  expect(left.inspect(a).eye).toBe(true);
  expect(left.inspect(b).eye).toBe(true);
  annotation.get(a.annotationUID).display.forViewport(axial).setVisible(true);
  const saved = left.snapshot();
  const capture = right.snapshot('effective');
  batch(() =>
    [annotation.get(a.annotationUID), annotation.get(b.annotationUID)].forEach(
      (item) => item.display.setVisible(false)
    )
  );
  left.restore(saved);
  right.restore(capture);
  expect(left.inspect(a).eye).toBe(true);
  expect(left.inspect(b).eye).toBe(false);
  expect(right.inspect(b).eye).toBe(true);
  annotation.get(a.annotationUID).display.forViewport(axial).resetVisibility();
  expect(left.inspect(a).eye).toBe(false);
});

it('keeps independent undo and redo across collection unload including grouped application steps', () => {
  store.addAnnotation(record('a'), { collectionId: 'A' });
  store.addAnnotation(record('b'), { collectionId: 'B' });
  const previous = annotation.get('a');
  const live = annotation.get('b');
  const application = jest.fn();
  live.lock();
  history.startGroupRecording();
  history.push({ dependencies: [previous], restoreMemo: application });
  previous.lock();
  history.endGroupRecording();
  live.unlock();
  expect(history.undo()).toBe(true);
  expect(unload({ collectionId: 'A' })).toBe(true);
  expect(history.canRedo).toBe(true);
  expect(history.canUndo).toBe(true);
  expect(history.undo()).toBe(true);
  expect(live.isLocked).toBe(false);
  expect(history.redo(2)).toBe(true);
  expect(live.isLocked).toBe(false);
  expect(application).not.toHaveBeenCalled();
  store.addAnnotation(record('a'), { collectionId: 'A' });
  expect(previous.lock()).toBe(false);
  expect(annotation.get('a').isLocked).toBe(false);
});

it('retains independent segment history through bulk annotation release, and vice versa', () => {
  store.addAnnotation(record('a'));
  addMask();
  segmentation.get('liver').lock();
  annotation.get('a').lock();
  store.removeAllAnnotations();
  expect(history.undo()).toBe(true);
  expect(segmentation.get('liver').isLocked).toBe(false);
  expect(history.canUndo).toBe(false);
  store.addAnnotation(record('a'));
  annotation.get('a').lock();
  segmentation.get('liver').lock();
  segmentation.removeAllSegmentations();
  expect(history.undo()).toBe(true);
  expect(annotation.get('a').isLocked).toBe(false);
  expect(history.canUndo).toBe(false);
});

it.each([true, false])(
  'keeps every direct lock in one undo step, parent first %s',
  (parentFirst) => {
    addMask();
    const parent = segmentation.get('liver');
    const child = parent.segment(2);
    const both = parentFirst ? [parent, child] : [child, parent];
    const lock = () =>
      batch(() => both.forEach((item) => item.lock()), { viewport: axial });
    history.clear();
    setReadOnly(area, true);
    expect(lock()).toMatchObject({ ok: false, reason: 'readOnly' });
    expect(parent.isLocked).toBe(false);
    expect(history.canUndo).toBe(false);
    setReadOnly(area, false);
    expect(lock()).toEqual({ ok: true, changed: true });
    expect(history.undo()).toBe(true);
    expect(child.isLocked).toBe(false);
    expect(parent.isLocked).toBe(false);
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toBe(true);
    expect(parent.isLocked).toBe(true);
    expect(parent.unlock()).toBe(true);
    expect(child.isLocked).toBe(true);
    expect(parent.segment(1).isLocked).toBe(false);
    expect(left.check('paint', area)).toMatchObject({ reason: 'locked' });
  }
);

it('honors an explicit annotation lock while leaving siblings inherited', () => {
  store.addAnnotation(record('a'));
  store.addAnnotation(record('b'));
  const parent = collections.get('default'),
    item = annotation.get('a');
  expect(() =>
    batch(() => {
      parent.lock();
      item.unlock();
    })
  ).toThrow(/Conflicting/);
  expect(parent.isLocked).toBe(false);
  batch(() => {
    parent.lock();
    item.lock();
  });
  expect(annotation.get('b').isLocked).toBe(true);
  parent.unlock();
  expect(item.isLocked).toBe(true);
  expect(annotation.get('b').isLocked).toBe(false);
});

it('rejects asynchronous batches but cannot recall work scheduled outside them', async () => {
  store.addAnnotation(record('a'));
  const item = annotation.get('a');
  const work = jest.fn();
  expect(() =>
    batch(async () => {
      work();
    })
  ).toThrow(/synchronous/);
  expect(work).not.toHaveBeenCalled();
  let later;
  expect(() =>
    batch(() => {
      item.lock();
      later = Promise.resolve().then(() => item.display.setVisible(false));
      return later;
    })
  ).toThrow(/synchronous/);
  expect(item.isLocked).toBe(false);
  expect(item.display.visible).toBe(true);
  await later;
  expect(item.display.visible).toBe(false);
});

it.each([true, false])(
  'checks every explicit unlock against staged parent access, parent first %s',
  (parentFirst) => {
    addMask();
    const organ = segmentation.get('liver'),
      lesion = organ.segment(2);
    lesion.lock();
    organ.lock();
    history.clear();
    const both = parentFirst ? [organ, lesion] : [lesion, organ];
    const update = () =>
      batch(() => both.forEach((item) => item.unlock()), { viewport: axial });
    setReadOnly(area, true);
    expect(update()).toMatchObject({ ok: false, reason: 'readOnly' });
    expect(organ.isLocked).toBe(true);
    setReadOnly(area, false);
    expect(update()).toEqual({ ok: true, changed: true });
    expect(lesion.isLocked).toBe(false);
    expect(history.undo()).toBe(true);
    expect(organ.isLocked).toBe(true);
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toBe(true);
    expect(lesion.isLocked).toBe(false);
  }
);

it('retires only abandoned data, without waiting for an undo attempt', () => {
  store.addAnnotation(record('a'));
  store.addAnnotation(record('b'));
  const first = annotation.get('a');
  annotation.get('b').lock();
  first.lock();
  first.unlock();
  expect(store.removeAnnotation('a')).toBe(true);
  expect(history.entries).toHaveLength(1);
  expect(history.undo()).toBe(true);
  expect(annotation.get('b').isLocked).toBe(false);
});

it('preflights the last lock, coalesces notifications and keeps pre-existing descendant choices', () => {
  addMask();
  store.addAnnotation(record('a'));
  const liver = segmentation.get('liver'),
    child = liver.segment(2);
  const length = annotation.get('a');
  child.lock();
  setReadOnly(a, true);
  const refused = jest.fn();
  const refresh = jest.fn(),
    stop = left.subscribe(refresh);
  eventTarget.addEventListener(Enums.Events.CHANGE_REFUSED, refused);
  try {
    expect(
      batch(() => {
        liver.lock();
        length.lock();
      })
    ).toMatchObject({ ok: false, reason: 'readOnly' });
    expect(liver.isLocked).toBe(false);
    expect(refused).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
    setReadOnly(a, false);
    refresh.mockClear();
    expect(
      batch(() => {
        child.lock();
        liver.lock();
        length.lock();
        liver.lock();
      })
    ).toEqual({ ok: true, changed: true });
    expect(refresh).toHaveBeenCalledTimes(1);
    history.undo();
    expect(child.isLocked).toBe(true);
    expect(liver.isLocked).toBe(false);
    expect(length.isLocked).toBe(false);
    expect(collections.get('unknown')).toBeUndefined();
    expect(setReadOnly({ collectionId: 'unknown' }, true)).toBe(false);
    expect(collections.get('unknown')).toBeUndefined();
  } finally {
    stop();
    eventTarget.removeEventListener(Enums.Events.CHANGE_REFUSED, refused);
  }
});

it('protects a live imported collection and unloads only that report', () => {
  const report = { collectionId: 'signed' };
  expect(setReadOnly(report, true)).toBe(false);
  expect(collections.get('signed')).toBeUndefined();
  store.addAnnotation(record('a'), report);
  addMask(report);
  store.addAnnotation(record('local'));
  const collection = collections.get('signed');
  expect(collection.isReadOnly).toBe(false);
  expect(setReadOnly(report, true)).toBe(true);
  expect(collection.isReadOnly).toBe(true);
  expect(store.removeAnnotation('a')).toBe(false);
  expect(segmentation.removeSegmentation('liver')).toBe(false);
  expect(unload(report)).toBe(true);
  expect(annotation.get('a')).toBeUndefined();
  expect(segmentation.get('liver')).toBeUndefined();
  expect(annotation.get('local')).toBeDefined();
});

it('reports an omitted collection separately from a closed eye, including action checks', () => {
  store.addAnnotation(record('a'), { collectionId: 'reader' });
  left.configure({ collections: { reader: 'edit' } });
  annotation.get(a.annotationUID).display.forViewport(axial).setVisible(false);
  expect(left.inspect(a)).toMatchObject({
    eligible: true,
    eye: false,
    visible: false,
    reason: 'hidden',
  });
  expect(left.check('edit', a)).toEqual({ allowed: false, reason: 'hidden' });
  expect(left.check('delete', a)).toEqual({ allowed: true });
  left.configure({ collections: { default: 'edit' } });
  expect(left.inspect(a)).toMatchObject({
    eligible: false,
    reason: 'collection',
  });
  expect(left.list('annotation')).toHaveLength(0);
  expect(left.check('create', { collectionId: 'reader' })).toEqual({
    allowed: false,
    reason: 'collection',
  });
  expect(left.check('lock', a)).toEqual({
    allowed: false,
    reason: 'collection',
  });
  expect(left.check('delete', a)).toEqual({
    allowed: false,
    reason: 'collection',
  });
  left.configure({ collections: { '*': 'view', default: 'edit' } });
  expect(left.check('delete', a)).toEqual({ allowed: false, reason: 'view' });
  expect(left.inspect(a)).toMatchObject({
    eligible: true,
    eye: false,
    mode: 'view',
    reason: 'hidden',
  });
  annotation.get(a.annotationUID).display.forViewport(axial).setVisible(true);
  expect(left.inspect(a).visible).toBe(true);
});

it('rejects the retired labelmap renderer flag in all display settings', () => {
  addMask();
  const style = { useSliceRendering: true };
  expect(() => segmentation.setDefaultStyle('Labelmap', style)).toThrow(
    /automatic/
  );
  expect(() => segmentation.get('liver').display.setStyle(style)).toThrow(
    /automatic/
  );
  expect(() => left.restore({ styles: { Labelmap: style } })).toThrow(
    /automatic/
  );
});

it.each(['smoothEdges', 'blendMode'])(
  'rejects %s on a segment in all presentation paths',
  (key) => {
    addMask();
    const style = { [key]: key === 'blendMode' ? 1 : true };
    const initial = left.snapshot();
    expect(() =>
      segmentation
        .get(area.segmentationId)
        .segment(area.segmentIndex)
        .display.forViewport(axial)
        .setStyle(style)
    ).toThrow(/whole labelmap/);
    expect(() =>
      segmentation
        .get(area.segmentationId)
        .segment(area.segmentIndex)
        .display.forViewport(axial)
        .setStyle(style, 'Labelmap')
    ).toThrow(/whole labelmap/);
    expect(() =>
      segmentation
        .get(area.segmentationId)
        .segment(area.segmentIndex)
        .display.forViewport(axial)
        .setHighlight(style)
    ).toThrow(/whole labelmap/);
    expect(() =>
      left.restore({ overrides: [{ target: area, style }] })
    ).toThrow(/whole labelmap/);
    expect(() =>
      left.restore({
        overrides: [{ target: area, styles: { Labelmap: style } }],
      })
    ).toThrow(/whole labelmap/);
    expect(left.snapshot()).toEqual(initial);
    expect(
      segmentation
        .get(mask.segmentationId)
        .display.forViewport(axial)
        .setStyle(style, 'Labelmap')
    ).toBe(true);
  }
);

it('keeps commands from a lock-event listener in a separate undo step', () => {
  store.addAnnotations([record('a'), record('b')]);
  history.clear();
  const listener = ({ detail }) => {
    if (detail.added.includes('a')) annotation.get('b').lock();
  };
  eventTarget.addEventListener(Enums.Events.ANNOTATION_LOCK_CHANGE, listener);
  try {
    expect(batch(() => annotation.get('a').lock())).toEqual({
      ok: true,
      changed: true,
    });
    expect(annotation.get('a').isLocked).toBe(true);
    expect(annotation.get('b').isLocked).toBe(true);
    expect(history.undo()).toBe(true);
    expect(annotation.get('b').isLocked).toBe(false);
    expect(annotation.get('a').isLocked).toBe(true);
    expect(history.undo()).toBe(true);
    expect(annotation.get('a').isLocked).toBe(false);
  } finally {
    eventTarget.removeEventListener(
      Enums.Events.ANNOTATION_LOCK_CHANGE,
      listener
    );
  }
});

it('keeps unsupported selection changes out of a staged display batch', () => {
  store.addAnnotation(record('a'));
  addMask();
  for (const change of [
    () => segmentation.segmentIndex.setActiveSegmentIndex('liver', 1),
    () => annotation.selection.setAnnotationSelected('a'),
  ]) {
    expect(() =>
      batch(() => {
        annotation
          .get(a.annotationUID)
          .display.forViewport(axial)
          .setVisible(false);
        change();
      })
    ).toThrow(/batch/i);
    expect(left.inspect(a).eye).toBe(true);
    expect(annotation.selection.isAnnotationSelected('a')).toBe(false);
    expect(segmentation.segmentIndex.getActiveSegmentIndex('liver')).toBe(2);
  }
});

it('keeps SR and mask style inheritance separate in a shared collection', () => {
  const report = { collectionId: 'default' };
  store.addAnnotation(record('a'), { readOnly: true });
  addMask();
  collections.get(report.collectionId).display.setStyle({ lineDash: '4,4' });
  annotation.get('a').display.setStyle({ color: 'red' });
  segmentation.get('liver').display.setStyle({ color: 'red' });
  collections
    .get(report.collectionId)
    .display.forViewport(axial)
    .setStyle({ fillAlpha: 0.3, outlineDash: '3,2' });
  expect(
    annotation.get(a.annotationUID).display.forViewport(axial).getStyle()
  ).toEqual({ lineDash: '4,4', color: 'red' });
  expect(
    segmentation.get(mask.segmentationId).display.forViewport(axial).getStyle()
  ).toEqual({
    color: 'red',
    fillAlpha: 0.3,
    outlineDash: '3,2',
  });
  expect(
    segmentation
      .get(area.segmentationId)
      .segment(area.segmentIndex)
      .display.forViewport(axial)
      .getStyle('Contour')
  ).toMatchObject({
    outlineDash: '3,2',
    fillAlpha: 0.3,
  });
  expect(
    segmentation
      .get(area.segmentationId)
      .segment(area.segmentIndex)
      .display.forViewport(axial)
      .getStyle('Labelmap')
  ).not.toHaveProperty('outlineDash');
  expect(
    segmentation
      .get(mask.segmentationId)
      .display.forViewport(axial)
      .getStyle('Surface')
  ).toEqual({ color: 'red', renderFullSurface: false });
  expect(() =>
    annotation
      .get(a.annotationUID)
      .display.forViewport(axial)
      .getStyle('Contour')
  ).toThrow();
  expect(() =>
    segmentation
      .get(mask.segmentationId)
      .display.forViewport(axial)
      .setStyle({ lineDash: '5,1' })
  ).toThrow();
  expect(() =>
    collections
      .get(report.collectionId)
      .display.forViewport(axial)
      .setStyle({ fillAlpha: 'bad' })
  ).toThrow();
  expect(() =>
    collections
      .get(report.collectionId)
      .display.forViewport(axial)
      .setStyle({ lineDash: '5,1' }, 'Labelmap')
  ).toThrow();
  collections
    .get(report.collectionId)
    .display.forViewport(axial)
    .setStyle({ lineDash: '1,1' });
  right.restore(JSON.parse(JSON.stringify(left.snapshot())));
  expect(
    annotation.get(a.annotationUID).display.forViewport(other).getStyle()
  ).toEqual({ color: 'red', lineDash: '1,1' });
  expect(
    segmentation
      .get(mask.segmentationId)
      .display.forViewport(other)
      .getStyle('Labelmap')
  ).toMatchObject({
    color: 'red',
    fillAlpha: 0.3,
  });
  expect(
    segmentation
      .get(mask.segmentationId)
      .display.forViewport(other)
      .getStyle('Labelmap')
  ).not.toHaveProperty('lineDash');
  expect(
    collections.get(report.collectionId).display.forViewport(other).resetStyle()
  ).toBe(true);
  expect(
    annotation.get(a.annotationUID).display.forViewport(other).getStyle()
      .lineDash
  ).toBe('4,4');
  expect(
    segmentation.get(mask.segmentationId).display.forViewport(other).getStyle()
  ).toEqual({ color: 'red' });
});

it('returns the active renderer color to the panel and rejects color inheritance on collections', () => {
  addMask();
  const reading = { collectionId: 'default' };
  expect(() =>
    collections.get(reading.collectionId).display.setStyle({ color: 'red' })
  ).toThrow(/color/);
  segmentation.get('liver').display.setStyle({ color: 'red' });
  expect(
    segmentation
      .get(area.segmentationId)
      .segment(area.segmentIndex)
      .display.forViewport(axial)
      .getColor()
  ).toEqual([255, 0, 0, 255]);
  segmentation
    .get(mask.segmentationId)
    .display.forViewport(axial)
    .setStyle({ color: 'rgba(5, 8, 10, 0.5)' }, 'Labelmap');
  segmentation
    .get(area.segmentationId)
    .segment(area.segmentIndex)
    .display.forViewport(axial)
    .setStyle({ color: '#1b42cc80' }, 'Contour');
  expect(
    segmentation
      .get(area.segmentationId)
      .segment(area.segmentIndex)
      .display.forViewport(axial)
      .getColor()
  ).toEqual([5, 8, 10, 128]);
  expect(
    segmentation
      .get(area.segmentationId)
      .segment(area.segmentIndex)
      .display.getColor()
  ).toEqual([255, 0, 0, 255]);
  segmentation
    .get(mask.segmentationId)
    .display.forViewport(axial)
    .setRepresentation('Contour');
  expect(
    segmentation
      .get(area.segmentationId)
      .segment(area.segmentIndex)
      .display.forViewport(axial)
      .getColor()
  ).toEqual([27, 66, 204, 128]);
  expect(() =>
    segmentation
      .get(area.segmentationId)
      .segment(area.segmentIndex)
      .display.forViewport(axial)
      .setStyle({ color: 'broken' })
  ).toThrow(/color/);
  expect(() =>
    collections
      .get(reading.collectionId)
      .display.forViewport(axial)
      .setStyle({ color: [255, -1, 0] })
  ).toThrow(/color/);
  expect(
    segmentation
      .get(area.segmentationId)
      .segment(area.segmentIndex)
      .display.forViewport(axial)
      .getColor()
  ).toEqual([27, 66, 204, 128]);
});

it('repeating a locked parent cannot authorize a child lock in a batch', () => {
  addMask();
  const parent = segmentation.get('liver');
  const child = parent.segment(2);
  parent.lock();
  history.clear();
  for (const viewport of [undefined, axial]) {
    expect(
      batch(
        () => {
          parent.lock();
          child.lock();
        },
        { viewport }
      )
    ).toMatchObject({ ok: false, reason: 'locked' });
    expect(history.canUndo).toBe(false);
  }
  expect(parent.unlock()).toBe(true);
  expect(child.isLocked).toBe(false);
});
