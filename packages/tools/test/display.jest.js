import {
  segmentation,
  context,
  addTool,
  removeTool,
  ProbeTool,
  KeyImageTool,
  LabelTool,
  ETDRSGridTool,
} from '../src';
import { setReadOnly } from '../src/stateManagement/records';
import { unload } from '../src/stateManagement/unload';
import { batch } from '../src/stateManagement/batch';
import {
  collections,
  liveAnnotation,
  liveSegmentation,
} from '../src/stateManagement/locking';
import {
  cache,
  displaySetRegistry,
  metaData,
  utilities,
  eventTarget,
} from '@cornerstonejs/core';
import { display, resetDisplay, releaseDisplay } from '../src/display';
import * as annotation from '../src/stateManagement/annotation';
import { addSegment } from '../src/stateManagement/segmentation/addSegment';
import { addSegmentations } from '../src/stateManagement/segmentation/addSegmentations';
import { defaultSegmentationStateManager as masks } from '../src/stateManagement/segmentation/SegmentationStateManager';
import { captureRevision } from '../src/utilities';
import { getStyleProperty } from '../src/stateManagement/annotation/config/helpers';
import { Events } from '../src/enums';

const history = utilities.HistoryMemo.DefaultHistoryMemo;
const length = { annotationUID: 'liver' };
const liver = { segmentationId: 'liver' };
const lesion = { ...liver, segmentIndex: 2 };
const vessel = { ...liver, segmentIndex: 1 };
const readerA = { collectionId: 'A' };
const readerB = { collectionId: 'B' };

function pane(renderingEngineId, group = 10, sets = ['PET']) {
  const reference = {
    FrameOfReferenceUID: 'frame',
    displaySetId: sets[0],
    dimensionGroupNumber: group,
  };
  return {
    renderingEngineId,
    id: 'axial',
    type: 'planar',
    element: document.createElement('div'),
    getFrameOfReferenceUID: () => reference.FrameOfReferenceUID,
    getViewReference: () => reference,
    getViewState: () => ({ dimensionGroupNumber: group }),
    getDisplaySets: () => sets.map((displaySetId) => ({ displaySetId })),
    getReferenceViewableCheck: () => (ref) => (ref.sliceIndex ?? 3) === 3,
  };
}

function measure(id = 'liver', metadata = {}) {
  return {
    annotationUID: id,
    metadata: {
      toolName: 'Length',
      FrameOfReferenceUID: 'frame',
      displaySetId: 'PET',
      dimensionGroupNumber: 10,
      ...metadata,
    },
    data: {
      label: id,
      handles: {
        points: [
          [0, 0, 0],
          [1, 1, 0],
        ],
      },
    },
  };
}

function mask(collectionId = 'A') {
  addSegmentations([
    {
      ...liver,
      collectionId,
      label: 'Liver',
      segments: { 1: { label: 'Vessel' }, 2: { label: 'Lesion' } },
      activeSegmentIndex: 2,
      source: { FrameOfReferenceUID: 'frame', displaySetId: 'PET' },
      representation: { type: 'Labelmap', data: { imageIds: [] } },
    },
  ]);
}

let left, right, first, second;

beforeEach(() => {
  for (const name of ['CT', 'PET', 'MR'])
    displaySetRegistry.add(name, { imageIds: [name + '-1'] });
  first = pane('first');
  second = pane('second', 20);
  left = context.forViewport(first);
  right = context.forViewport(second);
});

afterEach(() => {
  resetDisplay();
  annotation.state.removeAllAnnotations();
  masks.resetState();
  displaySetRegistry.clear();
});

it('does not silently choose the first row when an old active flag is present', () => {
  const representation = { type: 'Labelmap', data: { imageIds: [] } };
  const segments = { 1: {}, 2: { active: true } };
  expect(() =>
    addSegmentations([{ ...liver, representation, segments }])
  ).toThrow(/activeSegmentIndex/);
  expect(display.inspect(liver)).toBeUndefined();
  mask();
  expect(() =>
    masks.updateSegmentation(liver.segmentationId, { segments })
  ).toThrow(/activeSegmentIndex/);
  expect(() => addSegment(liver.segmentationId, { active: false })).toThrow(
    /select/
  );
  expect(masks.getSegmentation(liver.segmentationId).activeSegmentIndex).toBe(
    2
  );
});

it('checks pane and data access for programmatic geometry changes and records just the edited fields', () => {
  const record = measure();
  annotation.state.addAnnotation(record);
  const edit = (viewport, point) =>
    annotation.state.updateAnnotationData(
      record.annotationUID,
      { endCoordinate: point },
      { viewport, recordHistory: true }
    );
  left.configure({ collections: { default: 'view' } });
  expect(edit(first, [1, 2, 3])).toBe(false);
  left.restore({});
  expect(edit(second, [1, 2, 3])).toBe(false);
  setReadOnly(length, true);
  expect(edit(first, [1, 2, 3])).toBe(false);
  expect(record.data.endCoordinate).toBeUndefined();
  setReadOnly(length, false);
  history.clear();
  const point = [1, 2, 3];
  expect(edit(first, point)).toBe(true);
  point[1] = 99;
  expect(record.data.endCoordinate).toEqual([1, 2, 3]);
  expect(edit(first, [1, 2, 3])).toBe(false);
  record.data.label = 'new label';
  expect(history.undo()).toBe(true);
  expect(history.canUndo).toBe(false);
  expect(record.data).not.toHaveProperty('endCoordinate');
  expect(record.data.label).toBe('new label');
  expect(history.redo()).toBe(true);
  expect(record.data.endCoordinate).toEqual([1, 2, 3]);
  record.data.endCoordinate[1] = 20;
  expect(history.undo()).toBe(false);
  expect(record.data.endCoordinate).toEqual([1, 20, 3]);
});

it('refuses annotation data patches that would silently transfer ownership', () => {
  const record = measure();
  annotation.state.addAnnotation(record);
  expect(() =>
    annotation.state.updateAnnotationData(record.annotationUID, {
      segmentation: lesion,
    })
  ).toThrow();
  expect(record.data.segmentation).toBeUndefined();
});

it('publishes a committed placement once to the correct engine and leaves invalid and repeated writes silent', () => {
  mask('default');
  const placements = [];
  const other = jest.fn();
  const stop = left.subscribe(() =>
    placements.push(left.inspect(liver)?.representation)
  );
  const stopOther = right.subscribe(other);
  segmentation
    .get(liver.segmentationId)
    .display.forViewport(first)
    .setRepresentation('Contour');
  segmentation
    .get(liver.segmentationId)
    .display.forViewport(first)
    .setRepresentation('Contour');
  expect(() =>
    segmentation
      .get(lesion.segmentationId)
      .segment(lesion.segmentIndex)
      .display.forViewport(first)
      .setRepresentation('Surface')
  ).toThrow();
  expect(placements).toStrictEqual(['Contour']);
  expect(other).not.toHaveBeenCalled();

  expect(placements.at(-1)).toBe('Contour');
  segmentation
    .get('liver')
    .display.forViewport(second)
    .setRepresentation('Labelmap');
  expect(right.inspect(liver).representation).toBe('Labelmap');
  expect(other).toHaveBeenCalled();
  stopOther();
  stop();
  const count = placements.length;
  segmentation
    .get(liver.segmentationId)
    .display.forViewport(first)
    .resetRepresentation();
  expect(placements).toHaveLength(count);
});

it('keeps the palette private and reserves no color for previews', () => {
  const color = display.defaultSegmentColor(255);
  expect(color[3]).toBe(255);
  color[3] = 0;
  expect(display.defaultSegmentColor(255)[3]).toBe(255);
  expect(display.defaultSegmentColor(0)).toEqual([0, 0, 0, 0]);
  expect(display.defaultSegmentColor(1024)[3]).toBe(255);
});

it('starts with a real default collection and needs no pen configuration', () => {
  expect(left.drawTo).toBe('default');
  annotation.state.addAnnotation(measure());
  expect(annotation.state.getAnnotation('liver').collectionId).toBe('default');
  expect(left.inspect(length)).toMatchObject({
    collectionId: 'default',
    wouldDraw: true,
    mode: 'edit',
  });
  expect(right.inspect(length)).toMatchObject({
    reason: 'scope',
    eligible: false,
  });
  expect(left.list()).toHaveLength(1);
  expect(right.list()).toHaveLength(0);
});

it('applies tool, pane and object styles independently of ToolGroup membership', () => {
  annotation.state.addAnnotation(measure());
  const all = { toolName: '*' };
  const tool = { toolName: 'Length' };
  const group = { ...tool, toolGroupId: 'reading' };
  const spec = { ...group, viewport: first, annotationUID: 'liver' };
  const original = annotation.getDefaultStyle(tool.toolName);
  expect(original.color).toBe('rgb(255, 255, 0)');
  annotation.setDefaultStyle(all.toolName, { lineWidth: '2' });
  annotation.setDefaultStyle(tool.toolName, { color: 'cyan' });
  expect(() => left.setDefaultStyle(group, { color: 'yellow' })).toThrow(
    /toolGroupId/
  );
  expect(left.getDefaultStyle(tool)).toMatchObject({
    color: 'cyan',
    lineWidth: '2',
  });
  expect(getStyleProperty('color', spec)).toBe('cyan');
  left.setDefaultStyle(all, { color: 'blue' });
  left.setDefaultStyle(tool, { lineDash: '3,2' });
  expect(right.getDefaultStyle(tool)).toMatchObject({
    color: 'cyan',
    lineWidth: '2',
    lineDash: '',
  });
  expect(getStyleProperty('color', spec)).toBe('blue');
  expect(getStyleProperty('lineDash', spec)).toBe('3,2');
  right.restore(left.snapshot());
  expect(right.getDefaultStyle(tool)).toMatchObject({
    color: 'blue',
    lineWidth: '2',
    lineDash: '3,2',
  });
  left.resetStyles();
  expect(getStyleProperty('color', spec)).toBe('cyan');
  annotation.get(length.annotationUID).display.setStyle({ color: 'magenta' });
  expect(getStyleProperty('color', spec)).toBe('magenta');
  for (const key of [
    'locked',
    'visibility',
    'lockedSelected',
    'visibilityPassive',
    'readOnly',
  ]) {
    expect(() => left.setDefaultStyle(tool, { [key]: true })).toThrow();
  }
  expect(() =>
    left.restore({ overrides: [{ target: tool, visible: true }] })
  ).toThrow();
  expect(() =>
    left.setDefaultStyle({ ...tool, ...length }, { color: 'blue' })
  ).toThrow();
  expect(() =>
    left.setDefaultStyle({ toolName: '__proto__' }, { color: 'pink' })
  ).toThrow();
  display.resetStyles();
  right.resetStyles();
  expect(right.getDefaultStyle(tool)).toEqual(original);
});

it('chooses a representation for one target and resets just that choice', () => {
  mask('default');
  segmentation.get(liver.segmentationId).display.setRepresentation('Contour');
  segmentation
    .get(liver.segmentationId)
    .display.forViewport(first)
    .setVisible(false);
  segmentation
    .get(liver.segmentationId)
    .display.forViewport(first)
    .setRepresentation('Labelmap');
  expect(left.inspect(liver)).toMatchObject({
    representation: 'Labelmap',
    eye: false,
  });
  expect(right.inspect(liver).representation).toBe('Contour');
  segmentation
    .get(liver.segmentationId)
    .display.forViewport(first)
    .resetRepresentation();
  expect(left.inspect(liver)).toMatchObject({
    representation: 'Contour',
    eye: false,
  });
  expect(() =>
    segmentation
      .get(lesion.segmentationId)
      .segment(lesion.segmentIndex)
      .display.forViewport(first)
      .setRepresentation('Contour')
  ).toThrow(/setRepresentation/);
  segmentation.get(liver.segmentationId).display.resetRepresentation();
  expect(left.inspect(liver)).toMatchObject({
    representation: 'Labelmap',
    eye: false,
  });
});

it('chooses a sole editable collection and refuses an ambiguous new measurement', () => {
  left.configure({ collections: { A: 'edit', B: 'view' } });
  expect(left.drawTo).toBe('A');
  annotation.state.addAnnotation(measure(), { viewport: first });
  expect(left.inspect(length).collectionId).toBe('A');
  left.configure({ collections: { A: 'edit', B: 'edit' } });
  expect(left.drawTo).toBeUndefined();
  expect(left.check('create')).toEqual({
    allowed: false,
    reason: 'noDestination',
  });
  const refused = jest.fn();
  eventTarget.addEventListener(Events.CHANGE_REFUSED, refused);
  expect(
    annotation.state.addAnnotation(measure('bad'), { viewport: first })
  ).toBeUndefined();
  expect(annotation.state.getAnnotation('bad')).toBeUndefined();
  expect(refused.mock.calls[0][0].detail.reason).toBe('noDestination');
  eventTarget.removeEventListener(Events.CHANGE_REFUSED, refused);
  left.configure({ drawTo: 'B' });
  expect(left.drawTo).toBe('B');
  expect(left.inspect(length).collectionId).toBe('A');
  left.configure({ collections: { A: 'edit', default: 'edit' } });
  expect(left.drawTo).toBeUndefined();
  expect(left.check('create')).toEqual({
    allowed: false,
    reason: 'noDestination',
  });
  left.configure({ drawTo: 'default' });
  expect(left.drawTo).toBe('default');
});

it('keeps eyes and identities distinct across kinds, ancestors, engines and replacements', () => {
  annotation.state.addAnnotation(measure(), readerA);
  mask();
  for (const pane of [left, right])
    pane.configure({ collections: { A: 'edit' } });
  batch(() =>
    [
      annotation.get(length.annotationUID),
      segmentation.get(liver.segmentationId),
      segmentation.get(vessel.segmentationId).segment(vessel.segmentIndex),
      segmentation.get(lesion.segmentationId).segment(lesion.segmentIndex),
    ].forEach((item) => item.display.forViewport(first).setVisible(false))
  );
  batch(() =>
    [
      segmentation.get(liver.segmentationId),
      segmentation.get(lesion.segmentationId).segment(lesion.segmentIndex),
    ].forEach((item) => item.display.forViewport(first).setVisible(true))
  );
  expect(
    [length, liver, vessel, lesion].map((t) => left.inspect(t).eye)
  ).toEqual([false, true, false, true]);
  expect(right.inspect(length).eye).toBe(true);
  expect(left.list()).toHaveLength(4);
  expect(left.inspect(length)).toMatchObject({
    eligible: true,
    wouldDraw: false,
  });
  segmentation
    .get(liver.segmentationId)
    .display.forViewport(first)
    .setVisible(false);
  expect(left.inspect(lesion)).toMatchObject({ eye: true, visible: false });
  annotation.state.removeAnnotation('liver');
  annotation.state.addAnnotation(measure(), readerA);
  expect(left.inspect(length).eye).toBe(true);
  expect(left.inspect(liver).eye).toBe(false);
});

it('applies only valid patches and copies settings by value', () => {
  const patch = { collections: { A: 'edit' } };
  const rules = { annotation: { displaySet: 'same' } };
  left.configure(patch);
  left.scope.configure(rules);
  patch.collections.A = 'hidden';
  rules.annotation.displaySet = 'typo';
  left.scope.configure({ segmentation: {} });
  expect(left.drawTo).toBe('A');
  expect(() =>
    left.configure({
      collections: {},
      scope: { annotation: { displaySet: 'same' } },
    })
  ).toThrow(/view\.scope\.configure/);
  expect(() =>
    left.scope.configure({ annotation: { displaySets: 'same' } })
  ).toThrow();
  expect(() => left.configure({ collectons: {} })).toThrow();
  expect(() =>
    left.restore({
      overrides: [
        { target: length, visible: false },
        { target: { ...length, ...liver }, visible: false },
      ],
    })
  ).toThrow();
  expect(() => context.forViewport('axial')).toThrow();
  expect(left.snapshot()).toEqual({
    collections: { A: 'edit' },
    scope: { annotation: { displaySet: 'same' }, segmentation: {} },
  });
  const saved = left.snapshot();
  saved.collections.A = 'view';
  expect(left.drawTo).toBe('A');
  left.restore({});
  expect(left.drawTo).toBe('default');
});

it('renders highlights locally, never serializes them and preserves style edits made during a flash', () => {
  const { styleFor } = require('../src/display/settings');
  const { getEntry } = require('../src/stateManagement/records');
  mask();
  const render = (pane) =>
    styleFor(pane, getEntry(lesion), 'Labelmap').fillAlpha;
  segmentation
    .get(lesion.segmentationId)
    .segment(lesion.segmentIndex)
    .display.setStyle({ fillAlpha: 0.3 }, 'Labelmap');
  const saved = left.snapshot('effective');
  expect(
    segmentation
      .get(lesion.segmentationId)
      .segment(lesion.segmentIndex)
      .display.forViewport(first)
      .setHighlight({ fillAlpha: 0.8 })
  ).toBe(true);
  expect(render(first)).toBe(0.8);
  expect(render(second)).toBe(0.3);
  expect(left.snapshot('effective')).toEqual(saved);
  expect(
    segmentation
      .get(lesion.segmentationId)
      .segment(lesion.segmentIndex)
      .display.forViewport(first)
      .getStyle('Labelmap').fillAlpha
  ).toBe(0.3);
  segmentation
    .get(lesion.segmentationId)
    .segment(lesion.segmentIndex)
    .display.forViewport(first)
    .setStyle({ fillAlpha: 0.5 }, 'Labelmap');
  expect(render(first)).toBe(0.8);
  segmentation
    .get(lesion.segmentationId)
    .segment(lesion.segmentIndex)
    .display.forViewport(first)
    .setHighlight(null);
  expect(render(first)).toBe(0.5);
  expect(render(second)).toBe(0.3);
});

it('copies effective choices including inherited styles, independent of access policies', () => {
  mask();
  left.configure({
    collections: { A: 'edit' },
    activeSegmentationId: 'liver',
    renderInactiveSegmentations: false,
  });
  segmentation.get(liver.segmentationId).display.setStyle({ fillAlpha: 0.25 });
  segmentation
    .get(lesion.segmentationId)
    .segment(lesion.segmentIndex)
    .display.forViewport(first)
    .setStyle({ color: [14, 15, 16] });
  segmentation
    .get(vessel.segmentationId)
    .segment(vessel.segmentIndex)
    .display.forViewport(first)
    .setVisible(false);
  right.restore(left.snapshot('effective'));
  segmentation
    .get(vessel.segmentationId)
    .segment(vessel.segmentIndex)
    .display.forViewport(first)
    .setVisible(true);
  expect(right.inspect(vessel).eye).toBe(false);
  expect(
    segmentation
      .get(lesion.segmentationId)
      .segment(lesion.segmentIndex)
      .display.forViewport(second)
      .getStyle()
  ).toEqual({
    color: [14, 15, 16],
    fillAlpha: 0.25,
  });
  setReadOnly(liver, true);
  expect(right.check('paint', lesion)).toEqual({
    allowed: false,
    reason: 'readOnly',
  });
  expect(right.snapshot('effective')).not.toHaveProperty('readOnly');
});

it('reads shared eyes and protection without pretending a viewport can draw the item', () => {
  expect(display.inspect(length)).toBeUndefined();
  annotation.state.addAnnotation(measure());
  annotation.get(length.annotationUID).display.setVisible(false);
  annotation
    .get(length.annotationUID)
    .display.forViewport(first)
    .setVisible(true);
  setReadOnly({ collectionId: 'default' }, true);
  expect(display.inspect(length)).toEqual({
    target: length,
    collectionId: 'default',
    locked: false,
    readOnly: true,
    eye: false,
  });
  expect(left.inspect(length)).toMatchObject({
    eye: true,
    visible: true,
    readOnly: true,
  });
});

it('expires a worker result when its target changes, even after undo or ID reuse', () => {
  const absent = captureRevision(liver);
  mask('default');
  expect(absent()).toBe(false);
  const ready = captureRevision(lesion);
  segmentation
    .get(lesion.segmentationId)
    .segment(lesion.segmentIndex)
    .display.forViewport(first)
    .setVisible(false);
  expect(ready()).toBe(true);
  liveSegmentation(liver.segmentationId)?.lock();
  expect(ready()).toBe(false);
  history.undo();
  expect(ready()).toBe(false);
  const restored = captureRevision(lesion);
  expect(restored()).toBe(true);
  masks.resetState();
  mask('default');
  expect(restored()).toBe(false);
});

it('locks a selection as one action or leaves it unchanged if a member is read-only', () => {
  mask('default');
  annotation.state.addAnnotation(measure());
  const targets = [
    liveAnnotation(length.annotationUID),
    liveSegmentation(lesion.segmentationId).segment(lesion.segmentIndex),
    liveAnnotation(length.annotationUID),
  ];
  const lockAll = () => batch(() => targets.forEach((item) => item.lock()));
  expect(lockAll()).toEqual({ ok: true, changed: true });
  expect(display.inspect(length).locked).toBe(true);
  expect(display.inspect(lesion).locked).toBe(true);
  expect(lockAll()).toEqual({ ok: true, changed: false });
  expect(history.undo()).toBe(true);
  expect(display.inspect(length).locked).toBe(false);
  expect(display.inspect(lesion).locked).toBe(false);
  expect(history.canUndo).toBe(false);
  setReadOnly(liver, true);
  expect(lockAll()).toMatchObject({ ok: false, reason: 'readOnly' });
  expect(display.inspect(length).locked).toBe(false);
  expect(liveAnnotation('absent')).toBeUndefined();
  expect(display.inspect(length).locked).toBe(false);
  expect(batch(() => {})).toEqual({ ok: true, changed: false });
  setReadOnly(liver, false);
  expect(history.redo()).toBe(true);
  expect(display.inspect(length).locked).toBe(true);
});

it('can unload during a lock notification without replaying against the next read', () => {
  annotation.state.addAnnotation(measure(), { collectionId: 'A' });
  liveAnnotation(length.annotationUID)?.lock();
  const changeRead = () => {
    unload(readerA);
    annotation.state.addAnnotation(measure(), {
      collectionId: 'B',
      readOnly: true,
    });
  };
  eventTarget.addEventListener(Events.ANNOTATION_LOCK_CHANGE, changeRead);
  try {
    expect(history.undo()).toBe(true);
    expect(display.inspect(length)).toMatchObject({
      collectionId: 'B',
      readOnly: true,
      locked: false,
    });
    expect(history.canRedo).toBe(false);
    expect(history.canUndo).toBe(false);
  } finally {
    eventTarget.removeEventListener(Events.ANNOTATION_LOCK_CHANGE, changeRead);
  }
});

it('keeps a user lock across sign-off and resumes history on reopening', () => {
  annotation.state.addAnnotation(measure());
  expect(liveAnnotation(length.annotationUID)?.lock()).toBe(true);
  expect(liveAnnotation(length.annotationUID)?.lock()).toBe(false);
  expect(setReadOnly({ collectionId: 'default' }, true)).toBe(true);
  expect(history.canUndo).toBe(false);
  expect(history.undo()).toBe(false);
  expect(liveAnnotation(length.annotationUID)?.unlock()).toBe(false);
  setReadOnly({ collectionId: 'default' }, false);
  expect(left.inspect(length)).toMatchObject({ readOnly: false, locked: true });
  expect(history.undo()).toBe(true);
  expect(left.inspect(length).locked).toBe(false);
  expect(history.canUndo).toBe(false);
  setReadOnly(length, true);
  expect(history.redo()).toBe(false);
  setReadOnly(length, false);
  expect(history.redo()).toBe(true);
  expect(left.inspect(length).locked).toBe(true);
});

it('allows paint beside a protected segment, prevents deleting the whole mask', () => {
  mask();
  left.configure({ collections: { A: 'edit' } });
  right.configure({ collections: { A: 'view' } });
  liveSegmentation(vessel.segmentationId)?.segment(vessel.segmentIndex)?.lock();
  expect(left.check('paint', lesion).allowed).toBe(true);
  expect(left.check('paint', vessel)).toEqual({
    allowed: false,
    reason: 'locked',
  });
  expect(left.check('delete', liver).allowed).toBe(false);
  expect(right.check('paint', lesion).reason).toBe('view');
  expect(history.undo()).toBe(true);
  expect(left.check('delete', liver).allowed).toBe(true);
  expect(masks.getSegmentation('liver').segments[1].locked).toBe(false);
});

it('retains the selector when saving an empty read and validates a restore before writing', () => {
  const empty = annotation.state.save(readerA);
  expect(empty).toEqual({ selector: readerA, records: [] });
  annotation.state.addAnnotation(measure(), readerA);
  annotation.state.addAnnotation(measure('other'), readerB);
  const old = annotation.state.save(readerA);
  setReadOnly(length, true);
  expect(annotation.state.restore(empty)).toBe(false);
  setReadOnly(length, false);
  expect(
    annotation.state.restore({
      ...old,
      records: [measure('bad'), measure('other')],
    })
  ).toBe(false);
  expect(annotation.state.getAnnotation('liver')).toBeDefined();
  expect(annotation.state.getAnnotation('bad')).toBeUndefined();
  expect(annotation.state.restore(empty)).toBe(true);
  expect(annotation.state.getAnnotation('liver')).toBeUndefined();
  expect(annotation.state.getAnnotation('other')).toBeDefined();
  expect(annotation.state.restore(old)).toBe(true);
  old.records[0].data.label = 'corrupt';
  expect(annotation.state.getAnnotation('liver').data.label).toBe('liver');
});

it('checks all keys on a single source, guards frames and fails closed after disposal', () => {
  const fusion = context.forViewport(pane('fusion', 10, ['CT', 'PET']));
  annotation.state.addAnnotation(measure('liver', { displaySetId: 'MR' }));
  const releaseA = display.addScopeKey(
    'a',
    (place) => place.displaySetId !== 'PET'
  );
  const releaseB = display.addScopeKey(
    'b',
    (place) => place.displaySetId !== 'CT'
  );
  fusion.scope.configure({ annotation: { a: 'same', b: 'same' } });
  expect(fusion.inspect(length).reason).toBe('scope');
  fusion.scope.configure({ annotation: { a: 'same' } });
  expect(fusion.inspect(length).visible).toBe(true);
  releaseA();
  expect(fusion.inspect(length).reason).toBe('scope');
  releaseB();
  fusion.scope.configure({ annotation: {} });
  annotation.state.addAnnotation(
    measure('other', { FrameOfReferenceUID: 'other' })
  );
  expect(fusion.inspect({ annotationUID: 'other' }).reason).toBe(
    'frameOfReference'
  );
});

it('distinguishes a shared report from local drawings on the same image in one pass', () => {
  const remove = display.addScopeKey('sharedReport', {
    matches: ({ collectionId, sameSource }, shared) =>
      sameSource || collectionId === shared,
  });
  try {
    left.configure({ collections: { A: 'edit', B: 'view' } });
    left.scope.configure({ annotation: { sharedReport: 'B' } });
    const source = { displaySetId: 'CT', referencedImageId: 'CT-1' };
    annotation.state.addAnnotation(measure('local', source), readerA);
    annotation.state.addAnnotation(measure('report', source), readerB);
    annotation.state.addAnnotation(measure('another', source), readerA);
    expect(left.list('annotation').map((row) => row.target)).toEqual([
      { annotationUID: 'report' },
    ]);
    expect(left.inspect({ annotationUID: 'local' }).reason).toBe('scope');
    expect(left.inspect({ annotationUID: 'report' }).visible).toBe(true);
  } finally {
    remove();
  }
});

it('keeps a hydrated report in scope after scrolling a stack populated at mount', () => {
  const stack = {};
  displaySetRegistry.add('PET', stack);
  stack.imageIds = ['frame-1', 'frame-2'];
  first.getViewReference().referencedImageId = 'frame-1';
  annotation.state.addAnnotation(
    measure('liver', {
      displaySetId: undefined,
      dimensionGroupNumber: undefined,
      referencedImageId: 'frame-1',
      sliceIndex: 4,
    })
  );
  expect(left.inspect(length).visible).toBe(true);
  first.getViewReference().referencedImageId = 'frame-2';
  expect(left.inspect(length)).toMatchObject({
    visible: true,
    wouldDraw: false,
    position: 'otherSlice',
  });
  const other = context.forViewport(pane('other', 10, ['CT']));
  expect(other.inspect(length).reason).toBe('scope');
});

it('resolves a restored measurement by its frame even when the loader changed', () => {
  const uri = 'https://example.test/frames/1';
  displaySetRegistry.add('PET', { imageIds: ['wadors:' + uri] });
  annotation.state.addAnnotation(
    measure('liver', {
      displaySetId: 'old session',
      referencedImageId: 'dicomweb:' + uri,
    })
  );
  expect(left.inspect(length).eligible).toBe(true);
  const ct = context.forViewport(pane('ct', 10, ['CT']));
  expect(ct.inspect(length).reason).toBe('scope');
});

it('treats a previous session ID alone as unknown and respects a current source', () => {
  annotation.state.addAnnotation(
    measure('liver', { displaySetId: 'old session' })
  );
  expect(left.inspect(length).eligible).toBe(true);
  displaySetRegistry.add('old session', { imageIds: ['other'] });
  expect(left.inspect(length).reason).toBe('scope');
});

it('does not rescan the stack when a measurement belongs to another display set', () => {
  const imageIds = ['PET-1'];
  displaySetRegistry.add('PET', { imageIds });
  annotation.state.addAnnotation(
    measure('liver', { displaySetId: 'CT', referencedImageId: 'CT-1' })
  );
  const search = jest.spyOn(imageIds, 'includes');
  try {
    expect(left.inspect(length).reason).toBe('scope');
    expect(search).not.toHaveBeenCalledWith('CT-1');
  } finally {
    search.mockRestore();
  }
});

it('keeps the imported frame when a new display set reuses a volume name', () => {
  const getVolume = jest.spyOn(cache, 'getVolume').mockReturnValue({
    metadata: { FrameOfReferenceUID: 'frame' },
  });
  try {
    displaySetRegistry.add('PET', { volumeId: 'new volume' });
    annotation.state.addAnnotation(
      measure('liver', { FrameOfReferenceUID: 'older frame' })
    );
    expect(left.inspect(length).reason).toBe('frameOfReference');
  } finally {
    getVolume.mockRestore();
  }
});

it('does not use a synthetic frame to show a point from an unrelated real frame', () => {
  const noFrame = (type, imageId) =>
    type === 'imagePlaneModule' && imageId === 'PET-1' ? {} : undefined;
  metaData.addProvider(noFrame, 20000);
  try {
    annotation.state.addAnnotation(
      measure('liver', {
        FrameOfReferenceUID: 'a real but unrelated frame',
        displaySetId: undefined,
      })
    );
    left.scope.configure({ annotation: {} });
    expect(left.inspect(length).reason).toBe('frameOfReference');
  } finally {
    metaData.removeProvider(noFrame);
  }
});

it('keeps a slide without a frame with its images when copied to another pane', () => {
  const slide = pane('microscope');
  slide.type = 'wholeSlide';
  slide.getFrameOfReferenceUID = () => 'local-2';
  slide.getResolvedView = () => ({ getFrameOfReferenceUID: () => undefined });
  displaySetRegistry.add('duplicate', { imageIds: ['PET-1'] });
  annotation.state.addAnnotation(
    measure('liver', {
      displaySetId: 'duplicate',
      referencedImageId: 'PET-1',
      FrameOfReferenceUID: 'local-1',
    })
  );
  expect(context.forViewport(slide).inspect(length).eligible).toBe(true);
});

it('requires known values on both sides of a custom equality rule', () => {
  annotation.state.addAnnotation(measure('liver', { displaySetId: 'MR' }));
  const phase = display.addScopeKey(
    'phase',
    ({ displaySetId }) => ({ PET: 'systole', MR: 'diastole' })[displaySetId]
  );
  const combined = context.forViewport(pane('fusion', 10, ['CT', 'PET']));
  const plain = context.forViewport(pane('static', 10, ['CT']));
  for (const view of [combined, plain])
    view.scope.configure({ annotation: { phase: 'same' } });
  expect(combined.inspect(length).reason).toBe('scope');
  expect(plain.inspect(length)).toMatchObject({
    eligible: false,
    scopeKey: 'phase',
  });
  phase();
  expect(combined.inspect(length).reason).toBe('scope');
});

it('never borrows a static fusion partner to pass the dimension-group check', () => {
  const fusion = context.forViewport(pane('fusion', 20, ['CT', 'PET']));
  annotation.state.addAnnotation(measure());
  fusion.scope.configure({ annotation: { dimensionGroup: 'same' } });
  expect(fusion.inspect(length).reason).toBe('scope');
  fusion.scope.configure({ annotation: {} });
  expect(fusion.inspect(length).wouldDraw).toBe(true);
});

it('does not let an old cleanup remove a new scope registration', () => {
  const visit = ({ displaySetId }) => displaySetId;
  const old = display.addScopeKey('visit', visit);
  old();
  const current = display.addScopeKey('visit', visit);
  try {
    left.scope.configure({ annotation: { visit: 'same' } });
    annotation.state.addAnnotation(measure());
    old();
    expect(left.inspect(length).visible).toBe(true);
  } finally {
    current();
  }
  expect(left.inspect(length).reason).toBe('scope');
});

it('releases the current panel after the previous panel unsubscribes twice', () => {
  annotation.state.addAnnotation(measure());
  const stop = left.subscribe(jest.fn());
  stop();
  const refresh = jest.fn();
  const dispose = left.subscribe(refresh);
  try {
    stop();
    releaseDisplay(first);
    annotation.get(length.annotationUID).display.setVisible(false);
    expect(refresh).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it('refreshes shared readers for new data from another engine and keeps local eyes local', () => {
  annotation.state.addAnnotation(measure());
  const page = jest.fn();
  const other = jest.fn();
  const stop = display.subscribe(page);
  const stopOther = right.subscribe(other);
  annotation
    .get(length.annotationUID)
    .display.forViewport(first)
    .setVisible(false);
  expect(other).not.toHaveBeenCalled();
  expect(page).not.toHaveBeenCalled();
  utilities.triggerEvent(eventTarget, Events.ANNOTATION_MODIFIED, {
    annotation: measure(),
    viewportId: first.id,
    renderingEngineId: first.renderingEngineId,
  });
  expect(other).toHaveBeenCalledTimes(1);
  expect(page).toHaveBeenCalledTimes(1);
  expect(other.mock.calls[0][0]).toMatchObject({
    type: Events.ANNOTATION_MODIFIED,
    detail: { viewportId: first.id },
  });
  expect(page.mock.calls[0][0]).toBe(other.mock.calls[0][0]);
  stop();
  annotation.get(length.annotationUID).display.setStyle({ color: 'green' });
  expect(other).toHaveBeenCalledTimes(2);
  expect(page).toHaveBeenCalledTimes(1);
  stopOther();
});

it('resolves a mask once per refresh across its segment rows and its active choice', () => {
  const visit = jest.fn((place) => place.displaySetId);
  const remove = display.addScopeKey('visit', visit);
  try {
    mask('default');
    batch(() => {
      left.configure({
        activeSegmentationId: 'liver',
        renderInactiveSegmentations: false,
      });
      left.scope.configure({ segmentation: { visit: 'same' } });
    });
    visit.mockClear();
    expect(left.list().map((row) => row.target)).toEqual([
      liver,
      vessel,
      lesion,
    ]);
    expect(visit).toHaveBeenCalledTimes(2); // the mask and the viewport
    expect(left.list('segment')).toHaveLength(2);
    expect(visit).toHaveBeenCalledTimes(4); // never reuse a decision across updates
  } finally {
    remove();
  }
});

it('builds one position check per panel refresh and agrees with individual inspections', () => {
  const position = jest.spyOn(first, 'getReferenceViewableCheck');
  const examples = [
    measure('middle'),
    measure('first', { sliceIndex: 0 }),
    measure('last', { sliceIndex: 9 }),
  ];
  annotation.state.addAnnotations(examples);
  annotation.get('last').display.forViewport(first).setVisible(false);
  const rows = left.list('annotation');
  expect(position).toHaveBeenCalledTimes(1);
  expect(rows.map((row) => row.position)).toEqual([
    'onSlice',
    'otherSlice',
    'otherSlice',
  ]);
  expect(rows).toEqual(
    examples.map(({ annotationUID }) => left.inspect({ annotationUID }))
  );
});

it('reports a Probe, or a tool built on it, off the slice of a turned view as on another slice, and any other annotation of one point as on another plane', () => {
  class CustomProbeTool extends ProbeTool {
    static toolName = 'CustomProbe';
  }
  const tools = [
    ProbeTool,
    CustomProbeTool,
    KeyImageTool,
    LabelTool,
    ETDRSGridTool,
  ];
  tools.forEach(addTool);
  const reference = first.getViewReference();
  reference.viewPlaneNormal = [1, 0, 0];
  try {
    const onePoint = (id, toolName) => {
      const record = measure(id, {
        toolName,
        viewPlaneNormal: [0, 0, 1],
        sliceIndex: 9,
      });
      record.data.handles.points = [[0, 0, 0]];
      return record;
    };
    const line = measure('line', {
      viewPlaneNormal: [0, 0, 1],
      sliceIndex: 9,
    });
    annotation.state.addAnnotations([
      onePoint('probe', 'Probe'),
      onePoint('custom-probe', 'CustomProbe'),
      onePoint('key-image', 'KeyImage'),
      onePoint('label', 'Label'),
      onePoint('etdrs-grid', 'ETDRSGrid'),
      onePoint('unregistered', 'NotRegistered'),
      line,
    ]);
    const inspectEach = (ids) =>
      Object.fromEntries(
        ids.map((annotationUID) => {
          const { wouldDraw, position } = left.inspect({ annotationUID });
          return [annotationUID, { wouldDraw, position }];
        })
      );
    const each = (ids, position) =>
      Object.fromEntries(ids.map((id) => [id, { wouldDraw: false, position }]));
    const anyOrientation = ['probe', 'custom-probe'];
    const ownPlane = [
      'key-image',
      'label',
      'etdrs-grid',
      'unregistered',
      'line',
    ];

    expect(inspectEach(anyOrientation)).toEqual(
      each(anyOrientation, 'otherSlice')
    );
    expect(inspectEach(ownPlane)).toEqual(each(ownPlane, 'otherPlane'));
  } finally {
    delete reference.viewPlaneNormal;
    tools.forEach(removeTool);
  }
});

it('distinguishes a hidden eye from a different slice and releases subscriptions', () => {
  annotation.state.addAnnotation(measure('liver', { sliceIndex: 1 }));
  const refresh = jest.fn();
  const unsubscribe = left.subscribe(refresh);
  annotation
    .get(length.annotationUID)
    .display.forViewport(second)
    .setVisible(false);
  expect(refresh).not.toHaveBeenCalled();
  expect(left.inspect(length)).toMatchObject({
    eligible: true,
    visible: true,
    wouldDraw: false,
    position: 'otherSlice',
  });
  annotation
    .get(length.annotationUID)
    .display.forViewport(first)
    .setVisible(false);
  expect(refresh).toHaveBeenCalledTimes(1);
  unsubscribe();
  annotation
    .get(length.annotationUID)
    .display.forViewport(first)
    .setVisible(true);
  expect(refresh).toHaveBeenCalledTimes(1);
  left.subscribe(refresh);
  releaseDisplay(first);
  annotation.get(length.annotationUID).display.setVisible(false);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(() => left.restore({})).toThrow();
});

describe('field history', () => {
  const {
    updateSegment,
  } = require('../src/stateManagement/segmentation/updateSegment');
  const { setAnnotationLabel } = require('../src/utilities');
  const options = { recordHistory: true };

  it('keeps a later rename while undoing the geometry in the same patch', () => {
    const record = measure();
    annotation.state.addAnnotation(record);
    annotation.state.updateAnnotationData(
      'liver',
      { label: 'draft', endCoordinate: 7 },
      options
    );
    annotation.state.updateAnnotationData('liver', { label: 'new name' });
    expect(history.undo()).toBe(true);
    expect(record.data.label).toBe('new name');
    expect(record.data.endCoordinate).toBeUndefined();
    annotation.state.updateAnnotationData('liver', { label: 'liver' });
    expect(history.redo()).toBe(true);
    expect(record.data.endCoordinate).toBe(7);
    expect(record.data.label).toBe('liver');
  });

  it('keeps later segment statistics and labels when undoing a stored color change', () => {
    mask();
    const segment = () => masks.getSegmentation('liver').segments[2];
    // The application loads other values. That is no step.
    const load = (fields) =>
      masks.updateSegmentation('liver', { segments: { 2: fields } });
    const before = segment().color;
    const color = [152, 23, 37];
    updateSegment(lesion, { label: 'first', color, cachedStats: { count: 1 } });
    load({ label: 'later', cachedStats: { count: 2 } });
    expect(history.undo()).toBe(true);
    expect(segment()).toMatchObject({
      label: 'later',
      cachedStats: { count: 2 },
    });
    expect(segment().color).toEqual(before);
    load({ label: 'Lesion' });
    expect(history.redo()).toBe(true);
    expect(segment()).toMatchObject({
      label: 'Lesion',
      color,
      cachedStats: { count: 2 },
    });
  });

  it('plans a segment update and removal before changing either', () => {
    const {
      removeSegment,
    } = require('../src/stateManagement/segmentation/removeSegment');
    mask();
    const segment = () => masks.getSegmentation('liver').segments[2];
    history.startGroupRecording();
    updateSegment(lesion, { label: 'renamed' });
    removeSegment('liver', 2);
    history.endGroupRecording();
    expect(segment()).toBeUndefined();
    expect(history.undo()).toBe(true);
    expect(segment().label).toBe('Lesion');
    expect(history.redo()).toBe(true);
    expect(segment()).toBeUndefined();
  });

  it('undoes two edits to the same field in a group in order', () => {
    const record = measure();
    annotation.state.addAnnotation(record);
    history.startGroupRecording();
    annotation.state.updateAnnotationData('liver', { label: 'draft' }, options);
    setAnnotationLabel(record, undefined, 'final', options);
    history.endGroupRecording();
    expect(history.canUndo).toBe(true);
    expect(history.undo()).toBe(true);
    expect(record.data.label).toBe('liver');
    expect(history.redo()).toBe(true);
    expect(record.data.label).toBe('final');
  });
});

describe('real edit history', () => {
  it('holds edits during sign-off and restores a deleted measurement with its eyes', () => {
    const record = measure();
    annotation.state.addAnnotation(record);
    annotation.state.updateAnnotationData(
      'liver',
      { label: 'Second read' },
      { recordHistory: true }
    );
    setReadOnly(length, true);
    expect(history.undo()).toBe(false);
    expect(record.data.label).toBe('Second read');
    setReadOnly(length, false);
    expect(history.undo()).toBe(true);
    expect(record.data.label).toBe('liver');
    expect(history.redo()).toBe(true);
    annotation
      .get(length.annotationUID)
      .display.forViewport(first)
      .setVisible(false);
    annotation.state.removeAnnotation('liver', { recordHistory: true });
    expect(left.inspect(length)).toBeUndefined();
    setReadOnly({ collectionId: 'default' }, true);
    expect(history.undo()).toBe(false);
    setReadOnly({ collectionId: 'default' }, false);
    expect(history.undo()).toBe(true);
    expect(left.inspect(length).eye).toBe(false);
    expect(right.inspect(length).eye).toBe(true);
    expect(annotation.state.getAnnotation('liver').data.label).toBe(
      'Second read'
    );
    expect(history.redo()).toBe(true);
    expect(left.inspect(length)).toBeUndefined();
  });

  it('retires removed objects even after their replacements also leave', () => {
    annotation.state.addAnnotation(measure('reference'), readerA);
    collections.get(readerA.collectionId).lock();
    const record = measure();
    annotation.state.addAnnotation(record);
    annotation.state.removeAnnotation('liver', { recordHistory: true });
    annotation.state.addAnnotation(measure());
    annotation.state.removeAnnotation('liver');
    expect(history.undo()).toBe(true);
    expect(left.inspect(readerA).locked).toBe(false);
    expect(left.inspect(length)).toBeUndefined();
  });

  it('keeps a contour in its editable segment when another read receives new measurements', () => {
    addSegmentations([
      {
        ...liver,
        ...readerB,
        segments: { 2: {} },
        activeSegmentIndex: 2,
        representation: { type: 'Contour', data: { geometryIds: [] } },
      },
    ]);
    left.configure({ collections: { A: 'edit', B: 'edit' }, drawTo: 'A' });
    const contour = measure();
    contour.data.segmentation = lesion;
    expect(annotation.state.addAnnotation(contour, { viewport: first })).toBe(
      'liver'
    );
    expect(left.inspect(length).collectionId).toBe('B');
    liveSegmentation(lesion.segmentationId)
      ?.segment(lesion.segmentIndex)
      ?.lock();
    expect(display.inspect(length).locked).toBe(true);
    expect(left.check('addContour', lesion).reason).toBe('locked');
    annotation.state.removeAnnotation('liver');
    expect(annotation.state.getAnnotation('liver')).toBe(contour);
    expect(history.undo()).toBe(true);
    expect(display.inspect(length).locked).toBe(false);
    expect(right.inspect(lesion).eligible).toBe(false);
    right.configure({ collections: { B: 'edit' } });
    expect(right.inspect(lesion).eligible).toBe(true);
    expect(right.inspect(length).reason).toBe('scope');
  });

  it('preflights batch identity and never adds a partial batch', () => {
    expect(() =>
      annotation.state.addAnnotations([measure('one'), measure('one')])
    ).toThrow();
    expect(annotation.state.getAllAnnotations()).toHaveLength(0);
    const input = { ...liver, representation: { type: 'Contour', data: {} } };
    expect(() => addSegmentations([input, input])).toThrow();
    expect(masks.getSegmentation('liver')).toBeUndefined();
  });

  it('unloads protected records and their undo without reviving old UIDs', () => {
    annotation.state.addAnnotation(measure());
    liveAnnotation(length.annotationUID)?.lock();
    setReadOnly(length, true);
    annotation.state.removeAllAnnotations();
    expect(history.canUndo).toBe(false);
    expect(annotation.state.getAnnotation('liver')).toBeUndefined();
    annotation.state.addAnnotation(measure());
    expect(left.inspect(length)).toMatchObject({
      locked: false,
      readOnly: false,
    });
  });
});

describe('adding a segment', () => {
  const get = () => masks.getSegmentation('liver');
  const target = { ...liver, segmentIndex: 3 };
  const add = (props = {}) => addSegment('liver', props);

  it('restores selection and binding, holds for sign-off, and retires after reuse', () => {
    mask();
    expect(add({ label: 'New' })).toBe(3);
    const uid = get().segments[3].segmentUID;
    expect(get().activeSegmentIndex).toBe(3);
    setReadOnly(target, true);
    history.undo();
    expect(get().segments[3].segmentUID).toBe(uid);
    setReadOnly(target, false);
    history.undo();
    expect(get().segments[3]).toBeUndefined();
    expect(
      get().representationData.Labelmap.segmentBindings[3]
    ).toBeUndefined();
    expect(get().activeSegmentIndex).toBe(2);
    history.redo();
    expect(get().segments[3].segmentUID).toEqual(uid);
    expect(get().segmentOrder).toEqual([1, 2, 3]);
    history.undo();
    masks.updateSegmentation('liver', { segments: { 3: { label: 'Reused' } } });
    history.redo();
    expect(get().segments[3].label).toBe('Reused');
  });

  it('protects the parent and records a locked segment like any other', () => {
    mask();
    setReadOnly(liver, true);
    expect(add()).toBe(false);
    setReadOnly(liver, false);
    expect(add({ locked: true })).toBe(3);
    expect(left.inspect(target).locked).toBe(true);
    // Undo cannot reach an older step past this one.
    expect(history.undo()).toBe(true);
    expect(get().segments[3]).toBeUndefined();
    expect(history.redo()).toBe(true);
    expect(left.inspect(target).locked).toBe(true);
  });

  it('is no step for the rows that an application loads', () => {
    mask();
    masks.updateSegmentation('liver', { segments: { 3: {} } });
    expect(get().segments[3]).toBeDefined();
    expect(history.canUndo).toBe(false);
  });
});

describe('reader copies', () => {
  const {
    copySegment,
  } = require('../src/stateManagement/segmentation/copySegment');
  const {
    updateSegment,
  } = require('../src/stateManagement/segmentation/updateSegment');
  const {
    removeSegment,
  } = require('../src/stateManagement/segmentation/removeSegment');
  const source = { segmentationId: 'source', segmentIndex: 7 };
  const destination = { segmentationId: 'target' };
  const target = { ...destination, segmentIndex: 2 };

  function addImage(id, data) {
    const scalarData = new Uint8Array(data);
    const voxelManager = utilities.VoxelManager.createImageVoxelManager({
      width: 2,
      height: 2,
      scalarData,
      numberOfComponents: 1,
    });
    cache.putImageSync(id, {
      imageId: id,
      width: 2,
      height: 2,
      voxelManager,
      sizeInBytes: 4,
      getPixelData: () => scalarData,
      referencedImageId: 'PET-1',
    });
    return scalarData;
  }

  afterEach(() => cache.purgeCache());

  it('copies a family once even when the hole is named first and the source is signed off', () => {
    const root = measure('root');
    const hole = measure('hole');
    root.childAnnotationUIDs = ['hole'];
    hole.parentAnnotationUID = 'root';
    annotation.state.addAnnotations([root, hole], readerA);
    setReadOnly(readerA, true);
    const ids = annotation.state.copyAnnotations(['hole', 'root', 'root'], {
      ...readerB,
      recordHistory: true,
    });
    expect(ids[1]).toBe(ids[2]);
    expect(annotation.state.getAnnotation(ids[0]).parentAnnotationUID).toBe(
      ids[1]
    );
    expect(annotation.state.getAnnotations(readerB)).toHaveLength(2);
    expect(history.undo()).toBe(true);
    expect(annotation.state.getAnnotations(readerB)).toHaveLength(0);
    expect(annotation.state.getAnnotations(readerA)).toHaveLength(2);
    expect(history.redo()).toBe(true);
    expect(annotation.state.getAnnotations(readerB)).toHaveLength(2);
    setReadOnly(readerB, true);
    expect(history.undo()).toBe(false);
  });

  it('keeps the source appearance by default and lets an app distinguish a duplicate', () => {
    const color = [41, 12, 39, 255];
    addSegmentations([
      {
        segmentationId: 'source',
        segments: { 7: { label: 'Original', color } },
        representation: { type: 'Contour' },
      },
    ]);
    const root = measure('source');
    root.data.segmentation = source;
    annotation.state.addAnnotation(root);
    const to = { segmentationId: 'source' };
    const segments = () => masks.getSegmentation('source').segments;
    expect(copySegment({ from: source, to })).toBe(8);
    expect(segments()[8]).toMatchObject({ label: 'Original', color });
    const chosen = { label: 'Segment 9', color: [30, 80, 100, 255] };
    expect(copySegment({ from: source, to, ...chosen })).toBe(9);
    expect(segments()[9]).toMatchObject(chosen);
    expect(history.undo()).toBe(true);
    expect(segments()[9]).toBeUndefined();
    expect(history.redo()).toBe(true);
    expect(segments()[9]).toMatchObject(chosen);
    expect(segments()[7]).toMatchObject({ label: 'Original', color });
  });

  it('derives membership from root contours, including imports without explicit rows', () => {
    addSegmentations([
      {
        segmentationId: 'source',
        ...readerA,
        representation: { type: 'Contour' },
      },
    ]);
    const parent = measure('parent');
    const hole = measure('hole');
    for (const item of [parent, hole]) item.data.segmentation = source;
    annotation.state.addAnnotations([parent, hole]);
    const view = () =>
      masks.getSegmentation('source').representationData.Contour
        .annotationUIDsMap;
    expect([...view().get(7)]).toEqual(['parent', 'hole']);
    const old = view();
    old.get(7).clear();
    old.set(9, new Set(['phantom']));
    expect(view().has(9)).toBe(false);
    expect(view().get(7).size).toBe(2);
    annotation.state.addChildAnnotation(parent, hole);
    expect([...view().get(7)]).toEqual(['parent']);
    liveSegmentation(source.segmentationId)
      ?.segment(source.segmentIndex)
      ?.lock();
    expect(display.inspect({ annotationUID: 'hole' }).locked).toBe(true);
    expect(hole.isLocked).toBeFalsy();
    annotation.state.clearParentAnnotation(hole);
    expect([...view().get(7)]).toEqual(['parent']);
    liveSegmentation(source.segmentationId)
      ?.segment(source.segmentIndex)
      ?.unlock();
    annotation.state.clearParentAnnotation(hole);
    expect([...view().get(7)]).toEqual(['parent', 'hole']);
    annotation.state.removeAnnotation('parent', { recordHistory: true });
    expect([...view().get(7)]).toEqual(['hole']);
    expect(history.undo()).toBe(true);
    expect([...view().get(7)].sort()).toEqual(['hole', 'parent']);
  });

  it('preserves existing contours and restores exactly the copies on redo', () => {
    addSegmentations([
      {
        segmentationId: 'source',
        ...readerA,
        segments: { 7: {} },
        representation: { type: 'Contour' },
      },
      {
        ...destination,
        ...readerB,
        segments: { 2: { label: 'Consensus' } },
        representation: { type: 'Contour' },
      },
    ]);
    const root = measure('source');
    root.data.segmentation = source;
    const kept = measure('kept');
    kept.data.segmentation = target;
    annotation.state.addAnnotations([root, kept]);
    setReadOnly(readerA, true);
    const index = () =>
      masks
        .getSegmentation('target')
        .representationData.Contour.annotationUIDsMap.get(2);
    expect(copySegment({ from: source, to: target })).toBe(2);
    expect(index().size).toBe(2);
    expect(masks.getSegmentation('target').segments[2].label).toBe('Consensus');
    expect(history.undo()).toBe(true);
    expect([...index()]).toEqual(['kept']);
    expect(history.redo()).toBe(true);
    expect(index().size).toBe(2);
  });

  it('leaves no row or undo when every source voxel is protected in the destination', () => {
    addImage('input', [1, 0, 1, 0]);
    addImage('output', [1, 1, 1, 0]);
    addSegmentations([
      {
        segmentationId: 'source',
        segments: { 1: {} },
        representation: {
          type: 'Labelmap',
          data: {
            imageIds: ['input'],
            referencedImageIds: ['PET-1'],
          },
        },
      },
      {
        ...destination,
        segments: { 1: { locked: true } },
        representation: {
          type: 'Labelmap',
          data: {
            imageIds: ['output'],
            referencedImageIds: ['PET-1'],
          },
        },
      },
    ]);
    expect(
      copySegment({
        from: { segmentationId: 'source', segmentIndex: 1 },
        to: destination,
      })
    ).toBe(false);
    expect(Object.keys(masks.getSegmentation('target').segments)).toEqual([
      '1',
    ]);
    expect(history.canUndo).toBe(false);
  });

  it('takes back a copy but not a voxel that the application added to it', () => {
    addImage('input', [1, 0, 0, 0]);
    const pixels = addImage('output', [0, 1, 0, 0]);
    addSegmentations([
      {
        segmentationId: 'source',
        segments: { 1: {} },
        representation: {
          type: 'Labelmap',
          data: {
            imageIds: ['input'],
            referencedImageIds: ['PET-1'],
          },
        },
      },
      {
        ...destination,
        segments: { 1: {} },
        representation: {
          type: 'Labelmap',
          data: {
            imageIds: ['output'],
            referencedImageIds: ['PET-1'],
          },
        },
      },
    ]);
    expect(
      copySegment({
        from: { segmentationId: 'source', segmentIndex: 1 },
        to: destination,
      })
    ).toBe(2);
    pixels[3] = 2;
    expect(history.undo()).toBe(true);
    expect([...pixels]).toEqual([0, 1, 0, 2]);
    expect(masks.getSegmentation('target').segments[2]).toBeDefined();
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toBe(true);
    expect([...pixels]).toEqual([2, 1, 0, 2]);
  });

  it('copies a remapped label without overwriting signed-off voxels or a reused segment index', () => {
    const original = addImage('input', [1, 1, 0, 1]);
    const pixels = addImage('output', [0, 1, 0, 0]);
    const data = {
      imageIds: ['input'],
      referencedImageIds: ['PET-1'],
      segmentBindings: { 7: { labelmapId: 'source-storage-0', labelValue: 1 } },
    };
    addSegmentations([
      {
        segmentationId: 'source',
        ...readerA,
        segments: {
          7: { label: 'Lesion', cachedStats: { center: { world: [0, 1, 1] } } },
        },
        representation: { type: 'Labelmap', data },
      },
      {
        ...destination,
        ...readerB,
        segments: { 1: { locked: true } },
        representation: {
          type: 'Labelmap',
          data: { imageIds: ['output'], referencedImageIds: ['PET-1'] },
        },
      },
    ]);
    setReadOnly(readerA, true);
    expect(copySegment({ from: source, to: destination })).toBe(2);
    expect([...pixels]).toEqual([2, 1, 0, 2]);
    expect(masks.getSegmentation('target').segments[2].cachedStats).toEqual({});
    expect([...original]).toEqual([1, 1, 0, 1]);
    expect(updateSegment(target, { label: 'Renamed' })).toBe(true);
    expect(masks.getSegmentation('target').segments[1].locked).toBe(true);
    setReadOnly(target, true);
    expect(history.undo()).toBe(false);
    setReadOnly(target, false);
    // The new name is a step, and the copy is the one before it.
    expect(history.undo(2)).toBe(true);
    expect([...pixels]).toEqual([0, 1, 0, 0]);
    expect(history.redo(2)).toBe(true);
    expect([...pixels]).toEqual([2, 1, 0, 2]);
    expect(history.undo(2)).toBe(true);
    masks.updateSegmentation('target', {
      segments: { 2: { segmentIndex: 2, label: 'Replacement' } },
    });
    expect(history.redo()).toBe(false);
    expect([...pixels]).toEqual([0, 1, 0, 0]);
    removeSegment('target', 1);
    expect(masks.getSegmentation('target').segments[1]).toBeDefined();
  });
});

describe('annotation families and unload', () => {
  function family() {
    const parent = measure('parent');
    const hole = measure('hole');
    annotation.state.addAnnotations([parent, hole]);
    annotation.state.addChildAnnotation(parent, hole);
    return { parent, hole };
  }

  it('protects a hole through its parent and restores the family in a single undo', () => {
    const { parent, hole } = family();
    const root = { annotationUID: 'parent' };
    const child = { annotationUID: 'hole' };
    setReadOnly(root, true);
    annotation.state.clearParentAnnotation(hole);
    annotation.state.removeAnnotation('hole');
    expect(annotation.state.getParentAnnotation(hole)).toBe(parent);
    expect(left.check('edit', child).reason).toBe('readOnly');
    setReadOnly(root, false);
    annotation
      .get(root.annotationUID)
      .display.forViewport(first)
      .setVisible(false);
    expect(left.inspect(child).visible).toBe(false);
    annotation.state.removeAnnotation('parent', { recordHistory: true });
    expect(annotation.state.getAllAnnotations()).toHaveLength(0);
    expect(history.undo()).toBe(true);
    expect(annotation.state.getChildAnnotations(parent)).toEqual([hole]);
    expect(annotation.state.getParentAnnotation(hole)).toBe(parent);
    expect(left.inspect(child).visible).toBe(false);
    expect(history.redo()).toBe(true);
    expect(annotation.state.getAllAnnotations()).toHaveLength(0);
  });

  it('never lets an old create step delete a new child or a protected child', () => {
    const parent = measure('parent');
    annotation.state.addAnnotation(parent, { recordHistory: true });
    const child = measure('new');
    annotation.state.addAnnotation(child);
    annotation.state.addChildAnnotation(parent, child);
    setReadOnly({ annotationUID: 'new' }, true);
    expect(history.undo()).toBe(false);
    setReadOnly({ annotationUID: 'new' }, false);
    expect(history.undo()).toBe(false);
    expect(annotation.state.getChildAnnotations(parent)).toEqual([child]);
    expect(annotation.state.getAnnotation('new')).toBe(child);
  });

  it('retires the whole delete step if even one hole UID has been reused', () => {
    const { parent } = family();
    annotation.state.removeAnnotation('parent', { recordHistory: true });
    const fresh = measure('hole');
    annotation.state.addAnnotation(fresh);
    expect(history.undo()).toBe(false);
    expect(annotation.state.getAllAnnotations()).toEqual([fresh]);
  });

  it('refuses a cyclic snapshot before replacing any existing measurement', () => {
    const { parent } = family();
    const snapshot = annotation.state.save({ collectionId: 'default' });
    const [a, b] = snapshot.records;
    a.parentAnnotationUID = b.annotationUID;
    b.childAnnotationUIDs = [a.annotationUID];
    expect(annotation.state.restore(snapshot)).toBe(false);
    expect(annotation.state.getAnnotation('parent')).toBe(parent);
    expect(annotation.state.getChildAnnotations(parent)).toHaveLength(1);
  });

  it('removes one hole without leaving a dangling reference and undoes the link', () => {
    const { parent, hole } = family();
    annotation.state.removeAnnotation('hole', { recordHistory: true });
    expect(parent.childAnnotationUIDs).toEqual([]);
    expect(history.undo()).toBe(true);
    expect(annotation.state.getChildAnnotations(parent)).toEqual([hole]);
    expect(history.redo()).toBe(true);
    expect(parent.childAnnotationUIDs).toEqual([]);
  });

  it('rejects a cycle before writing any part of a batch', () => {
    const a = measure('a'),
      b = measure('b');
    a.parentAnnotationUID = 'b';
    b.parentAnnotationUID = 'a';
    expect(() => annotation.state.addAnnotations([a, b])).toThrow('Cyclic');
    expect(annotation.state.getAllAnnotations()).toHaveLength(0);
  });

  it('publishes one batch event and unloads one protected read without affecting another', () => {
    const batch = jest.fn();
    const added = jest.fn();
    const removed = jest.fn();
    eventTarget.addEventListener(Events.ANNOTATIONS_ADDED, batch);
    eventTarget.addEventListener(Events.ANNOTATION_ADDED, added);
    eventTarget.addEventListener(Events.COLLECTION_REMOVED, removed);
    try {
      mask();
      const records = [measure('a'), measure('b')];
      annotation.state.addAnnotations(records, readerA);
      expect(batch).toHaveBeenCalledTimes(1);
      expect(batch.mock.calls[0][0].detail).toEqual({
        annotations: records,
        collectionIds: ['A'],
      });
      expect(added).not.toHaveBeenCalled();
      annotation.state.addAnnotation(measure('c'), readerB);
      expect(added).toHaveBeenCalledTimes(1);
      collections.get(readerA.collectionId)?.lock();
      setReadOnly(readerA, true);
      expect(unload(readerA)).toBe(true);
      expect(removed.mock.calls[0][0].detail).toEqual({
        collectionId: 'A',
        annotationUIDs: ['a', 'b'],
        segmentationIds: ['liver'],
      });
      expect(masks.getSegmentation('liver')).toBeUndefined();
      expect(annotation.state.getAnnotations(readerB)).toHaveLength(1);
      expect(history.canUndo).toBe(false);
      expect(unload({ collectionId: 'default' })).toBe(true);
      expect(left.drawTo).toBe('default');
      expect(annotation.state.addAnnotation(measure('a'), readerA)).toBe('a');
      expect(left.inspect(readerA).readOnly).toBe(false);
    } finally {
      eventTarget.removeEventListener(Events.ANNOTATIONS_ADDED, batch);
      eventTarget.removeEventListener(Events.ANNOTATION_ADDED, added);
      eventTarget.removeEventListener(Events.COLLECTION_REMOVED, removed);
    }
  });
});

it('inherits live defaults by representation, independent of pane and target eyes', () => {
  mask();
  left.configure({ collections: { A: 'edit' } });
  segmentation.setDefaultStyle('Labelmap', { fillAlpha: 0.44 });
  segmentation
    .get(lesion.segmentationId)
    .segment(lesion.segmentIndex)
    .display.setStyle({ outlineWidth: 6 }, 'Contour');
  left.setDefaultStyle('Labelmap', { renderFill: false });
  segmentation
    .get(liver.segmentationId)
    .display.forViewport(first)
    .setStyle({ outlineWidth: 10 }, 'Labelmap');
  segmentation
    .get(lesion.segmentationId)
    .segment(lesion.segmentIndex)
    .display.forViewport(first)
    .setStyle({ outlineOpacity: 0.25 }, 'Labelmap');
  segmentation.setDefaultStyle('Labelmap', { fillAlpha: 0.65 });
  expect(
    segmentation
      .get(lesion.segmentationId)
      .segment(lesion.segmentIndex)
      .display.forViewport(first)
      .getStyle('Labelmap')
  ).toMatchObject({
    fillAlpha: 0.65,
    outlineWidth: 10,
    renderFill: false,
    outlineOpacity: 0.25,
  });
  expect(
    segmentation
      .get(lesion.segmentationId)
      .segment(lesion.segmentIndex)
      .display.forViewport(second)
      .getStyle('Labelmap')
  ).toMatchObject({
    fillAlpha: 0.65,
    outlineWidth: 3,
    renderFill: true,
    outlineOpacity: 1,
  });
  expect(
    segmentation
      .get(lesion.segmentationId)
      .segment(lesion.segmentIndex)
      .display.forViewport(first)
      .getStyle('Contour')
  ).toMatchObject({
    outlineWidth: 6,
    renderFill: true,
  });
  right.restore(left.snapshot('effective'));
  expect(
    segmentation
      .get(lesion.segmentationId)
      .segment(lesion.segmentIndex)
      .display.forViewport(second)
      .getStyle('Labelmap')
  ).toEqual(
    segmentation
      .get(lesion.segmentationId)
      .segment(lesion.segmentIndex)
      .display.forViewport(first)
      .getStyle('Labelmap')
  );
  segmentation
    .get(lesion.segmentationId)
    .segment(lesion.segmentIndex)
    .display.forViewport(first)
    .resetStyle(undefined, 'Labelmap');
  expect(
    segmentation
      .get(lesion.segmentationId)
      .segment(lesion.segmentIndex)
      .display.forViewport(first)
      .getStyle('Labelmap').outlineOpacity
  ).toBe(1);
  segmentation
    .get(lesion.segmentationId)
    .segment(lesion.segmentIndex)
    .display.forViewport(first)
    .setVisible(false);
  left.resetStyles();
  expect(
    segmentation
      .get(lesion.segmentationId)
      .segment(lesion.segmentIndex)
      .display.forViewport(first)
      .getStyle('Labelmap')
  ).toEqual(segmentation.getDefaultStyle('Labelmap'));
  expect(left.inspect(lesion).eye).toBe(false);
  expect(left.collections).toEqual({ A: 'edit' });
  expect(
    segmentation
      .get(lesion.segmentationId)
      .segment(lesion.segmentIndex)
      .display.forViewport(second)
      .getStyle('Labelmap').outlineOpacity
  ).toBe(0.25);
  expect(() => right.setDefaultStyle('Contour', { readOnly: true })).toThrow();
  expect(() => right.setDefaultStyle('Unknown', {})).toThrow();
});

it('allows explicit active and inactive settings to change after binding', () => {
  mask('default');
  expect(left.activeSegmentationId).toBe('liver');
  left.configure({ activeSegmentationId: 'liver' });
  expect(left.activeSegmentationId).toBe('liver');
  left.configure({
    renderInactiveSegmentations: false,
    collections: { default: 'view' },
  });
  expect(left.renderInactiveSegmentations).toBe(false);
  expect(left.drawTo).toBeUndefined();
  expect(right.renderInactiveSegmentations).toBe(true);
  expect(right.drawTo).toBe('default');
  left.restore({});
  expect(left.renderInactiveSegmentations).toBe(true);
});

it('checks a panel operation without needing a matching viewport and records only real changes', () => {
  const record = measure();
  annotation.state.addAnnotation(record, { ...readerA, recordHistory: true });
  expect(display.check('edit', length)).toEqual({ allowed: true });
  expect(left.check('edit', length)).toMatchObject({ allowed: false });
  expect(history.undo()).toBe(true);
  expect(display.check('edit', length)).toEqual({
    allowed: false,
    reason: 'noTarget',
  });
  expect(history.redo()).toBe(true);
  liveAnnotation(length.annotationUID)?.lock();
  expect(display.check('edit', length)).toEqual({
    allowed: false,
    reason: 'locked',
  });
  expect(display.check('lock', length)).toEqual({ allowed: true });
  expect(
    annotation.state.removeAnnotation('liver', { recordHistory: true })
  ).toBe(false);
  expect(history.undo()).toBe(true);
  expect(display.check('delete', length)).toEqual({ allowed: true });
  expect(
    annotation.state.removeAnnotation('liver', { recordHistory: true })
  ).toBe(true);
  setReadOnly(readerA, true);
  expect(history.undo()).toBe(false);
  setReadOnly(readerA, false);
  expect(history.undo()).toBe(true);
  expect(annotation.state.getAnnotation('liver')).toBe(record);
});

it('restores a locked reading in one step, including its user locks and sign-off', () => {
  const record = measure();
  annotation.state.addAnnotation(record, readerA);
  liveAnnotation(length.annotationUID)?.lock();
  history.startGroupRecording();
  liveAnnotation(length.annotationUID)?.unlock();
  annotation.state.removeAnnotation('liver', { recordHistory: true });
  history.endGroupRecording();

  setReadOnly(readerA, true);
  expect(history.undo()).toBe(false);
  expect(annotation.state.getAnnotation('liver')).toBeFalsy();
  setReadOnly(readerA, false);
  expect(history.canUndo).toBe(true);
  expect(history.undo()).toBe(true);
  expect(annotation.state.getAnnotation('liver')).toBe(record);
  expect(record.isLocked).toBe(true);
  expect(history.redo()).toBe(true);
  expect(annotation.state.getAnnotation('liver')).toBeFalsy();

  // A reused UID cannot revive either member of the old group.
  const replacement = measure();
  annotation.state.addAnnotation(replacement, readerA);
  expect(history.undo()).toBe(false);
  expect(annotation.state.getAnnotation('liver')).toBe(replacement);
  expect(replacement.isLocked).toBeFalsy();
});

it('can replay create and lock together without borrowing a replacement', () => {
  const record = measure();
  history.startGroupRecording();
  annotation.state.addAnnotation(record, { recordHistory: true });
  liveAnnotation(length.annotationUID)?.lock();
  history.endGroupRecording();
  expect(history.undo()).toBe(true);
  expect(annotation.state.getAnnotation('liver')).toBeFalsy();
  expect(history.redo()).toBe(true);
  expect(annotation.state.getAnnotation('liver')).toBe(record);
  expect(record.isLocked).toBe(true);
});

it('records one history step for a batch even with nothing mounted', () => {
  const records = [measure('a'), measure('b')];
  annotation.state.addAnnotations(records, { recordHistory: true });
  expect(history.undo()).toBe(true);
  expect(history.canUndo).toBe(false);
  expect(annotation.state.getAllAnnotations()).toEqual([]);
  expect(history.redo()).toBe(true);
  expect(annotation.state.getAllAnnotations()).toEqual(records);
});
it('redraws the requested viewport instance when two engines share an ID', () => {
  const {
    annotationRenderingEngine,
  } = require('../src/stateManagement/annotation/AnnotationRenderingEngine');
  const { triggerAnnotationRender } = require('../src/utilities');
  const draw = jest
    .spyOn(annotationRenderingEngine, 'renderViewport')
    .mockImplementation(() => {});
  try {
    expect(second.id).toEqual(first.id);
    triggerAnnotationRender([second]);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(draw).toHaveBeenCalledWith(second.element);
    releaseDisplay(second);
    triggerAnnotationRender([first, second]);
    expect(draw).toHaveBeenCalledTimes(2);
    expect(draw).toHaveBeenLastCalledWith(first.element);
  } finally {
    draw.mockRestore();
  }
});

it('creates an imported contour row once and keeps each contour protected by its segment', () => {
  addSegmentations([
    {
      ...liver,
      collectionId: 'A',
      representation: { type: 'Contour', data: {} },
    },
  ]);
  const target = { ...liver, segmentIndex: 9 };
  const records = ['first', 'second'].map((id) => ({
    ...measure(id),
    data: { segmentation: target },
  }));
  expect(annotation.state.addAnnotations(records)).toEqual(['first', 'second']);
  expect(
    display.list('segment').filter((item) => item.target.segmentIndex === 9)
  ).toHaveLength(1);
  expect(
    masks
      .getSegmentation('liver')
      .representationData.Contour.annotationUIDsMap.get(9)
  ).toEqual(new Set(['first', 'second']));
  liveSegmentation(target.segmentationId)?.segment(target.segmentIndex)?.lock();
  expect(display.inspect({ annotationUID: 'second' }).locked).toBe(true);
  expect(
    annotation.state.addAnnotation({
      ...measure('later'),
      data: { segmentation: target },
    })
  ).toBeUndefined();
  expect(annotation.state.getAnnotation('later')).toBeUndefined();
});

it('reports a changed representation once per pane and ignores a repeated choice', () => {
  mask('default');
  const a = jest.fn(),
    b = jest.fn();
  const offA = left.subscribe(a),
    offB = right.subscribe(b);
  try {
    segmentation
      .get(liver.segmentationId)
      .display.forViewport(first)
      .setRepresentation('Contour');
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    segmentation
      .get(liver.segmentationId)
      .display.forViewport(first)
      .setRepresentation('Contour');
    expect(a).toHaveBeenCalledTimes(1);
    segmentation
      .get(liver.segmentationId)
      .display.forViewport(second)
      .setRepresentation('Contour');
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    expect(left.inspect({ segmentationId: 'missing' })).toBeUndefined();
    expect(() =>
      context.forViewport({ renderingEngineId: 'absent', viewportId: 'absent' })
    ).toThrow();
    expect(a).toHaveBeenCalledTimes(1);
  } finally {
    offA();
    offB();
  }
});
describe('annotation gestures', () => {
  const LengthTool = require('../src/tools/annotation/LengthTool').default;
  const tool = () => new LengthTool();
  function edit(a, change, instance = tool()) {
    instance.createMemo(null, a);
    change(a.data);
    instance.doneEditMemo();
  }
  it('preflights repeated geometry changes without writing during a query', () => {
    const a = measure();
    annotation.state.addAnnotation(a);
    const coordinate = () => a.data.handles.points[0][0];
    history.startGroupRecording();
    edit(a, (d) => {
      d.handles.points[0][0] = 5;
    });
    edit(a, (d) => {
      d.handles.points[0][0] = 9;
    });
    history.endGroupRecording();
    expect(history.canUndo).toBe(true);
    expect(coordinate()).toBe(9);
    expect(history.undo()).toBe(true);
    expect(coordinate()).toBe(0);
    expect(history.redo()).toBe(true);
    expect(coordinate()).toBe(9);
  });

  it('waits for the gesture to finish, skips empty edits and preserves later names and render state', () => {
    const a = measure();
    annotation.state.addAnnotation(a);
    const t = tool();
    t.createMemo(null, a);
    a.data.handles.points[0][0] = 7;
    expect(history.canUndo).toBe(false);
    t.doneEditMemo();
    a.data.label = 'renal';
    const stats = (a.data.cachedStats = { value: 10 });
    a.data.handles.activeHandleIndex = 1;
    const box = (a.data.handles.textBox = {
      hasMoved: false,
      worldPosition: [1, 2, 3],
      worldBoundingBox: {},
    });
    expect(history.undo()).toBe(true);
    expect(a.data.handles.points[0][0]).toBe(0);
    expect(a.data.handles.activeHandleIndex).toBe(1);
    expect(a.data.handles.textBox).toBe(box);
    expect(a.data.label).toBe('renal');
    expect(a.data.cachedStats).toBe(stats);
    edit(a, (d) => {
      d.handles.textBox.worldPosition[0]++;
    });
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toBe(true);
    expect(a.data.handles.points[0][0]).toBe(7);
    expect(a.data.label).toBe('renal');
  });
  it('retires a conflicting part for good while still applying the independent text box move', () => {
    const a = measure();
    a.data.handles.textBox = { hasMoved: false, worldPosition: [1, 2, 3] };
    annotation.state.addAnnotation(a);
    edit(a, (d) => {
      d.label = 'second';
      d.handles.textBox = { hasMoved: true, worldPosition: [2, 3, 4] };
    });
    a.data.label = 'third';
    const bounds = (a.data.handles.textBox.worldBoundingBox = {});
    expect(history.undo()).toBe(true);
    expect(a.data.label).toBe('third');
    expect(a.data.handles.textBox.hasMoved).toBe(false);
    a.data.label = 'liver';
    expect(history.redo()).toBe(true);
    expect(a.data.handles.textBox.worldBoundingBox).toBe(bounds);
    expect(a.data.handles.textBox.worldPosition).toEqual([2, 3, 4]);
    expect(a.data.label).toBe('liver');
  });
  it('keeps a later contour, even if it still has the same handles, and skips the obsolete step', () => {
    const a = measure();
    a.data.contour = {
      closed: true,
      polyline: [
        [1, 0, 1],
        [2, 0, 1],
        [3, 1, 1],
      ],
    };
    annotation.state.addAnnotation(a);
    edit(a, (d) => {
      d.label = 'second';
    });
    edit(a, (d) => {
      d.handles.points[0][0] = 1;
      d.contour.polyline[0][0] = 4;
    });
    a.data.contour.polyline[0][0] = 6;
    expect(history.undo()).toBe(true);
    expect(a.data.label).toBe('liver');
    expect(a.data.handles.points[0][0]).toBe(1);
    expect(a.data.contour.polyline[0][0]).toBe(6);
    a.data.contour.polyline[0][0] = 4;
    expect(history.redo()).toBe(true);
    expect(history.undo()).toBe(true);
    expect(a.data.contour.polyline[0][0]).toBe(4);
  });
  it('restores a spline and its holes after render reverses its loop and rebuilds its polyline', () => {
    const a = measure();
    const spline = (a.data.spline = { instance: {} });
    a.data.handles.points.push([2, 0, 0]);
    a.data.contour = {
      closed: true,
      polyline: [
        [0, 0, 0],
        [10, 0, 0],
        [10, 10, 0],
        [0, 10, 0],
      ],
      holes: [
        {
          polyline: [
            [1, 1, 0],
            [8, 1, 0],
            [1, 8, 0],
          ],
          handles: { points: [[1, 1, 0]] },
        },
      ],
    };
    annotation.state.addAnnotation(a);
    const hole = () => a.data.contour.holes[0];
    edit(a, (d) => {
      d.handles.points[0][0] = 5;
      hole().handles.points[0][0] = 6;
    });
    a.data.handles.points.reverse();
    a.data.handles.points.push(a.data.handles.points.shift());
    a.data.contour.polyline = [[1, 2, 3]];
    expect(history.undo()).toBe(true);
    expect(a.data.handles.points[0][0]).toBe(0);
    expect(a.data.spline).toBe(spline);
    expect(hole().handles.points[0][0]).toBe(1);
    expect(history.redo()).toBe(true);
    expect(hole().handles.points[0][0]).toBe(6);
    // A conflicting boundary replacement retires the obsolete edit.
    hole().handles.points[0][0] = 7;
    expect(history.undo()).toBe(false);
    expect(hole().handles.points[0][0]).toBe(7);
  });
  it('keeps the placed text box while the style hides it', () => {
    const a = measure();
    const t = tool();
    t.getLinkedTextBoxStyle = () => ({ visibility: false });
    const box = (a.data.handles.textBox = {
      hasMoved: true,
      worldPosition: [2, 3, 4],
    });
    t.renderLinkedTextBoxAnnotation({
      enabledElement: { viewport: first },
      annotation: a,
    });
    expect(a.data.handles.textBox).toBe(box);
  });
});
describe('threshold ROI slice ranges', () => {
  it.each(['Rectangle', 'Circle'])(
    'writes the %s range along the stored normal, without waiting for a render',
    (shape) => {
      const record = measure('liver', {
        toolName: shape + 'ROIStartEndThreshold',
        viewPlaneNormal: [0, -1, 0],
      });
      const { data } = record;
      data.startCoordinate = 2;
      data.endCoordinate = 6;
      const before = utilities.deepClone(data.handles.points);
      annotation.state.addAnnotation(record);
      const change = (start, end) =>
        annotation.state.setSliceRange(
          'liver',
          { start, end },
          { viewport: first, recordHistory: true }
        );
      expect(change([4, 8, 10], new Float32Array([4, 10, 5]))).toBe(true);
      expect(data.startCoordinate).toBe(8);
      expect(data.endCoordinate).toBe(10);
      expect(data.handles.points.map((p) => p[1])).toEqual(
        shape === 'Circle' ? [9, 1] : [8, 8]
      );
      expect(change(8, 10)).toBe(false);
      for (const mutate of [
        () => change(7, 11),
        () => history.undo(),
        () => history.clear(),
      ]) {
        expect(() =>
          batch(() => {
            liveAnnotation('liver').lock();
            try {
              mutate();
            } catch {
              /* must still abort this batch */
            }
          })
        ).toThrow(/batch/);
        expect(liveAnnotation('liver').isLocked).toBe(false);
        expect(data.endCoordinate).toBe(10);
        expect(history.canUndo).toBe(true);
      }
      expect(history.undo()).toBe(true);
      expect(data.startCoordinate).toBe(2);
      expect(data.endCoordinate).toBe(6);
      expect(data.handles.points).toEqual(before);
      expect(history.canUndo).toBe(false);
      expect(history.redo()).toBe(true);
      setReadOnly(length, true);
      expect(change(10, 4)).toBe(false);
      expect(data.endCoordinate).toBe(10);
    }
  );
  it('refuses unsupported tools and invalid ranges before changing data', () => {
    const a = measure();
    annotation.state.addAnnotation(a);
    expect(annotation.state.setSliceRange('liver', { end: 5 })).toBe(false);
    expect(a.data.endCoordinate).toBeUndefined();
    expect(history.canUndo).toBe(false);
  });
});
