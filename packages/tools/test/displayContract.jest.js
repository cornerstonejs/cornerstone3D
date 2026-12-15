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
  left = display.forViewport(axial);
  right = display.forViewport(other);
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
    left.configure({ scope: { annotation: new Map([['displaySet', 'same']]) } })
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
  right.setVisible({ annotationUID: 'hidden' }, false);
  const query = { toolName: 'Length', FrameOfReferenceUID: frame };
  expect(store.getAnnotations(query)).toHaveLength(3);
  expect(right.list('annotation').filter((row) => row.visible)).toHaveLength(1);
  expect(store.getNumberOfAnnotations).toBeUndefined();
  expect(() => store.getAnnotations('Length', other.element)).toThrow();
  expect(() => store.removeAnnotations('Length', other.element)).toThrow();
  expect(() => store.removeAnnotations(query, other.element)).toThrow();
  expect(store.removeAnnotations(query, { viewport: other })).toBe(false);
  expect(store.getAnnotations(query)).toHaveLength(3);
  right.configure({ scope: { annotation: { dimensionGroup: 'same' } } });
  expect(store.removeAnnotations(query, { viewport: other })).toBe(true);
  expect(store.getAnnotations(query)).toHaveLength(0);
});

it('keeps transient guides out of data queries, snapshots and user clears', () => {
  state.tools.Guide = { toolClass: { annotationKind: 'toolState' } };
  try {
    const guide = record('guide', 'CT', 'alice', 'Guide');
    store.addAnnotation(guide);
    store.addAnnotation(record('a'));
    display.setVisible(a, false);
    expect(store.getAnnotations({}).map((row) => row.annotationUID)).toEqual([
      'a',
    ]);
    expect(store.getAllAnnotations()).toHaveLength(1);
    expect(store.save().records).toHaveLength(1);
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
  const paneA = display.forViewport(pane('pet', ['PET']));
  store.addAnnotation(record('a'));
  addMask();
  expect(paneA.inspect(a).eligible).toBe(false);
  expect(paneA.inspect(area).eligible).toBe(false);
  paneA.configure({ scope: { annotation: { dimensionGroup: 'same' } } });
  const saved = JSON.parse(JSON.stringify(paneA.snapshot()));
  expect(saved.scope).toEqual({
    segmentation: { displaySet: 'same' },
    annotation: { dimensionGroup: 'same' },
  });
  expect(paneA.inspect(a).eligible).toBe(true);
  const peer = display.forViewport(pane('pet2', ['PET']));
  expect(peer.inspect(a).eligible).toBe(false);
  initializeScope();
  const fresh = display.forViewport(pane('pet3', ['PET']));
  expect(fresh.inspect(mask).eligible).toBe(true);
  fresh.restore(saved);
  expect(fresh.inspect(mask).eligible).toBe(false);
  expect(fresh.inspect(a).eligible).toBe(true);
  fresh.configure({
    scope: { default: {}, annotation: { displaySet: 'same' } },
  });
  expect(fresh.inspect(mask).eligible).toBe(true);
  expect(fresh.inspect(a).eligible).toBe(false);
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
  const fusion = display.forViewport(pane('fusion', ['SCOUT', 'PET']));
  const settings = { scope: { annotation: { study: 'same', coverage: 0.8 } } };
  fusion.configure(settings);
  store.addAnnotation(record('a'));
  expect(fusion.inspect(a)).toMatchObject({
    reason: 'scope',
    eligible: false,
    scopeKey: 'coverage',
  });
  const saved = fusion.snapshot();
  expect(() =>
    fusion.configure({ scope: { default: { coverage: 7 } } })
  ).toThrow();
  expect(() =>
    fusion.configure({ scope: { where: { study: 'x' } } })
  ).toThrow();
  expect(fusion.snapshot()).toEqual(saved);
  fusion.configure({ scope: { annotation: { study: 'same' } } });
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
  left.configure({ scope: choices });
  expect(left.inspect(b).scopeKey).toBe('reader');
  expect(left.list('segment').map((row) => row.target)).toEqual([area]);
  expect(accepts).toHaveBeenCalledTimes(2);
  left.configure({ scope: { where: { data: false } } });
  expect(left.inspect(area).scopeKey).toBe('data');
  expect(left.check('paint', area)).toMatchObject({
    allowed: false,
    scopeKey: 'data',
  });
  const later = display.forViewport(pane('later', ['CT'], 20));
  later.configure({ scope: choices });
  expect(later.inspect(a)).toMatchObject({
    eligible: false,
    scopeKey: 'dimensionGroup',
  });
  left.configure({ scope: { where: { reader: null } } });
  expect(left.inspect(b).eligible).toBe(true);
  expect(left.inspect(area).eligible).toBe(false);
  left.configure({ scope: { where: null } });
  expect(left.inspect(area).eligible).toBe(true);
});

it('checks native surfaces with the same source and segment rules including a true frame mismatch', () => {
  addMask({
    representation: { type: 'Surface', data: { geometryIds: new Map() } },
  });
  right.configure({ scope: { segmentation: { displaySet: 'same' } } });
  expect(right.inspect(mask)).toMatchObject({
    eligible: false,
    scopeKey: 'displaySet',
  });
  right.configure({ scope: { segmentation: {} } });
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
  left.configure({ editing: false });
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
      left.setVisible(a, false);
      left.setStyle(a, { color: 'green' });
      right.setVisible(a, false);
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
        left.setVisible(a, true);
        left.setVisible(a, false);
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
      left.setVisible(a, false);
      right.setStyle(a, { fillAlpha: 0.5 });
    },
    () => {
      left.setVisible(a, false);
      right.setStyle('Surface', { fillAlpha: 1 });
    },
    () => {
      left.setVisible(a, false);
      throw new Error('cancel');
    },
    () => {
      left.setVisible(a, false);
      annotation.get('a').lock();
    },
    () => {
      annotation.get('a').lock();
      left.setVisible(a, false);
    },
    () => {
      left.setVisible(a, false);
      batch(() => {});
    },
    () => {
      left.setVisible(a, false);
      unload(a);
    },
    () => {
      left.setVisible(a, false);
      store.removeAnnotation('a');
    },
    () => {
      left.setVisible(a, false);
      setReadOnly(a, true);
    },
    () => {
      left.setVisible(a, false);
      store.updateAnnotationData('a', { label: 'test' });
    },
    () => {
      left.setVisible(a, false);
      return Promise.resolve();
    },
    async () => left.setVisible(a, false),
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
  expect(() =>
    left.configure({ scope: { annotation: ['displaySet'] } })
  ).toThrow();
  expect(() =>
    left.configure({ scope: { annotation: { displaySet: true } } })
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
      left.setVisible(a, false);
      right.setVisible(a, false);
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
  display.setVisible(a, true);
  batch(() => display.setVisible(b, true));
  store.addAnnotations([
    { ...record('a'), isVisible: false },
    { ...record('b'), isVisible: false },
  ]);
  expect(left.inspect(a).eye).toBe(true);
  expect(left.inspect(b).eye).toBe(true);
  left.setVisible(a, true);
  const saved = left.snapshot();
  const capture = right.snapshot('effective');
  display.setVisible([a, b], false);
  left.restore(saved);
  right.restore(capture);
  expect(left.inspect(a).eye).toBe(true);
  expect(left.inspect(b).eye).toBe(false);
  expect(right.inspect(b).eye).toBe(true);
  left.setVisible(a, null);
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

it('reports an omitted collection separately from a closed eye, including action checks', () => {
  store.addAnnotation(record('a'), { collectionId: 'reader' });
  left.configure({ collections: { reader: 'edit' } });
  left.setVisible(a, false);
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
  left.setVisible(a, true);
  expect(left.inspect(a).visible).toBe(true);
});

it.each(['smoothEdges', 'useSliceRendering', 'blendMode'])(
  'rejects %s on a segment in all presentation paths',
  (key) => {
    addMask();
    const style = { [key]: key === 'blendMode' ? 1 : true };
    const initial = left.snapshot();
    expect(() => left.setStyle(area, style)).toThrow(/whole labelmap/);
    expect(() => left.setStyle(area, style, 'Labelmap')).toThrow(
      /whole labelmap/
    );
    expect(() => left.setHighlight(area, style)).toThrow(/whole labelmap/);
    expect(() =>
      left.restore({ overrides: [{ target: area, style }] })
    ).toThrow(/whole labelmap/);
    expect(() =>
      left.restore({
        overrides: [{ target: area, styles: { Labelmap: style } }],
      })
    ).toThrow(/whole labelmap/);
    expect(left.snapshot()).toEqual(initial);
    expect(left.setStyle(mask, style, 'Labelmap')).toBe(true);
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
        left.setVisible(a, false);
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
  display.setStyle(report, { lineDash: '4,4', color: 'red' });
  left.setStyle(report, { fillAlpha: 0.3, outlineDash: '3,2' });
  expect(left.getStyle(a)).toEqual({ lineDash: '4,4', color: 'red' });
  expect(left.getStyle(mask)).toEqual({
    color: 'red',
    fillAlpha: 0.3,
    outlineDash: '3,2',
  });
  expect(left.getStyle(area, 'Contour')).toMatchObject({
    outlineDash: '3,2',
    fillAlpha: 0.3,
  });
  expect(left.getStyle(area, 'Labelmap')).not.toHaveProperty('outlineDash');
  expect(left.getStyle(mask, 'Surface')).toEqual({ color: 'red' });
  expect(() => left.getStyle(a, 'Contour')).toThrow();
  expect(() => left.setStyle(mask, { lineDash: '5,1' })).toThrow();
  expect(() => left.setStyle(report, { fillAlpha: 'bad' })).toThrow();
  expect(() =>
    left.setStyle(report, { lineDash: '5,1' }, 'Labelmap')
  ).toThrow();
  left.setStyle(report, { lineDash: '1,1' });
  right.restore(JSON.parse(JSON.stringify(left.snapshot())));
  expect(right.getStyle(a)).toEqual({ color: 'red', lineDash: '1,1' });
  expect(right.getStyle(mask, 'Labelmap')).toMatchObject({
    color: 'red',
    fillAlpha: 0.3,
  });
  expect(right.getStyle(mask, 'Labelmap')).not.toHaveProperty('lineDash');
  expect(right.setStyle(report, null)).toBe(true);
  expect(right.getStyle(a).lineDash).toBe('4,4');
  expect(right.getStyle(mask)).toEqual({ color: 'red' });
});

it('returns the active renderer color to the panel and accepts CSS colors on collections', () => {
  addMask();
  const reading = { collectionId: 'default' };
  display.setStyle(reading, { color: 'red' });
  expect(left.getSegmentColor(area)).toEqual([255, 0, 0, 255]);
  left.setStyle(mask, { color: 'rgba(5, 8, 10, 0.5)' }, 'Labelmap');
  left.setStyle(area, { color: '#1b42cc80' }, 'Contour');
  expect(left.getSegmentColor(area)).toEqual([5, 8, 10, 128]);
  expect(display.getSegmentColor(area)).toEqual([255, 0, 0, 255]);
  left.setRepresentation(mask, 'Contour');
  expect(left.getSegmentColor(area)).toEqual([27, 66, 204, 128]);
  expect(() => left.setStyle(area, { color: 'broken' })).toThrow(/color/);
  expect(() => left.setStyle(reading, { color: [255, -1, 0] })).toThrow(
    /color/
  );
  expect(left.getSegmentColor(area)).toEqual([27, 66, 204, 128]);
});
