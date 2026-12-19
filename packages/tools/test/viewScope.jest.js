import {
  displaySetRegistry,
  eventTarget,
  cache,
  utilities,
} from '@cornerstonejs/core';
import { annotation, batch, context, segmentation, Enums } from '../src';
import { display, resetDisplay } from '../src/display';
import { initializeScope } from '../src/display/settings';
import { draftFor } from '../src/display/draft';
import { defaultSegmentationStateManager as masks } from '../src/stateManagement/segmentation/SegmentationStateManager';

const store = annotation.state;
const frame = 'frame';
const mask = { segmentationId: 'liver' };
const vessel = { ...mask, segmentIndex: 1 };
const lesion = { ...mask, segmentIndex: 2 };
const a = { annotationUID: 'a' },
  b = { annotationUID: 'b' },
  c = { annotationUID: 'c' };
const builtIn = {
  annotation: { displaySet: 'same', dimensionGroup: 'same' },
  segmentation: { dimensionGroup: 'same' },
};

function pane(id, sets = ['CT']) {
  return {
    id,
    type: 'planar',
    renderingEngineId: 'engine',
    element: document.createElement('div'),
    getFrameOfReferenceUID: () => frame,
    getViewReference: () => ({
      FrameOfReferenceUID: frame,
      displaySetId: sets[0],
      dimensionGroupNumber: 10,
    }),
    getViewState: () => ({ dimensionGroupNumber: 10 }),
    getDisplaySets: () => sets.map((displaySetId) => ({ displaySetId })),
  };
}
function record(annotationUID, reviewer = 'alice') {
  return {
    annotationUID,
    metadata: {
      FrameOfReferenceUID: frame,
      displaySetId: 'CT',
      toolName: 'Length',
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
function maskInput(segmentationId = mask.segmentationId) {
  return {
    segmentationId,
    activeSegmentIndex: 2,
    segments: { 1: { label: 'Vessel' }, 2: { label: 'Lesion' } },
    source: { FrameOfReferenceUID: frame, displaySetId: 'CT' },
    representation: { type: 'Labelmap', data: { imageIds: [] } },
  };
}
function addMask(segmentationId) {
  const input = maskInput(segmentationId);
  segmentation.addSegmentations([input]);
  return segmentation.get(input.segmentationId);
}
/** Record the viewport of every display change until stopped. */
function watchChanges() {
  const seen = [];
  const listener = ({ detail }) => seen.push(detail.viewportId);
  eventTarget.addEventListener(Enums.Events.DISPLAY_MODIFIED, listener);
  return {
    seen,
    stop: () =>
      eventTarget.removeEventListener(Enums.Events.DISPLAY_MODIFIED, listener),
  };
}

let leftViewport, rightViewport, left, right;
beforeEach(() => {
  for (const id of ['CT', 'PET'])
    displaySetRegistry.add(id, { imageIds: [id + '-1'] });
  leftViewport = pane('left');
  rightViewport = pane('right');
  left = context.forViewport(leftViewport);
  right = context.forViewport(rightViewport);
});
afterEach(() => {
  resetDisplay();
  displaySetRegistry.clear();
});

it('reads a detached copy without selecting a mask or notifying', () => {
  segmentation.addSegmentations([maskInput(), maskInput('other')]);
  left.scope.exclude(a);
  const changes = watchChanges();
  try {
    const read = left.scope.get();
    expect(read).toEqual({ ...builtIn, exclude: [a] });
    read.exclude.push(mask);
    read.annotation.displaySet = 'typo';
    read.segmentation.displaySet = 'same';
    expect(left.scope.get()).toEqual({ ...builtIn, exclude: [a] });
    expect(left.inspect(mask).eligible).toBe(true);
    expect(left.activeSegmentationId).toBeUndefined();
    expect(right.scope.get()).toEqual({ ...builtIn, exclude: [] });
    expect(changes.seen).toEqual([]);
  } finally {
    changes.stop();
  }
});

it('changes one exception at a time, so one caller never undoes another', () => {
  store.addAnnotation(record('a'));
  addMask();
  // A findings panel takes a measurement out of the left viewport.
  left.scope.exclude(a);
  // A conversion button takes the mask out and brings it back.
  left.scope.exclude(mask);
  expect(left.scope.reset(mask)).toBe(true);
  expect(left.inspect(a)).toMatchObject({
    eligible: false,
    reason: 'scope',
    scopeKey: 'exclude',
  });
  expect(left.inspect(mask).eligible).toBe(true);
  expect(left.scope.exclude(a)).toBe(false);
  expect(left.scope.reset(mask)).toBe(false);
  expect(left.scope.get().exclude).toEqual([a]);
  expect(right.inspect(a).eligible).toBe(true);
});

it('resets one child and keeps an independent parent or sibling exception', () => {
  addMask();
  for (const target of [mask, vessel, lesion]) left.scope.exclude(target);
  left.scope.reset(vessel);
  expect(left.scope.get().exclude).toEqual([mask, lesion]);
  // The excluded parent still keeps the child out.
  expect(left.inspect(vessel)).toMatchObject({
    eligible: false,
    scopeKey: 'exclude',
  });
  left.scope.reset(mask);
  expect(left.inspect(vessel).eligible).toBe(true);
  expect(left.inspect(lesion)).toMatchObject({
    eligible: false,
    scopeKey: 'exclude',
  });
  expect(left.check('paint', lesion)).toMatchObject({
    allowed: false,
    reason: 'scope',
  });
  expect(right.inspect(lesion).eligible).toBe(true);
});

it('leaves an excluded mask out of one viewport and keeps its data and display choices', () => {
  const liver = addMask();
  const onLeft = liver.display.forViewport(leftViewport);
  onLeft.setStyle({ fillAlpha: 0.3 }, 'Labelmap');
  liver.display.setStyle({ outlineWidth: 3 }, 'Labelmap');
  liver.segment(1).display.forViewport(leftViewport).setVisible(false);
  left.scope.exclude(mask);
  expect(left.list('segmentation')).toEqual([]);
  expect(left.list('segment')).toEqual([]);
  expect(right.list('segmentation').map((row) => row.target)).toEqual([mask]);
  expect(segmentation.get('liver')).toBeDefined();
  // A "show all" built on the panel rows never reaches the excluded mask.
  batch(() => {
    for (const row of left.list('segment')) {
      const { segmentationId, segmentIndex } = row.target;
      const item = segmentation.get(segmentationId).segment(segmentIndex);
      item.display.forViewport(leftViewport).setVisible(true);
    }
  });
  left.scope.reset(mask);
  expect(left.inspect(vessel)).toMatchObject({ eligible: true, eye: false });
  expect(onLeft.getStyle('Labelmap')).toMatchObject({
    fillAlpha: 0.3,
    outlineWidth: 3,
  });
  expect(right.inspect(vessel).visible).toBe(true);
});

it('excludes a contour annotation by its annotation UID', () => {
  segmentation.addSegmentations([
    {
      ...maskInput(),
      source: undefined,
      representation: { type: 'Contour' },
    },
  ]);
  const outline = record('outline');
  outline.metadata.toolName = 'PlanarFreehandContourSegmentationTool';
  outline.data.contour = {
    closed: true,
    polyline: [
      [0, 0, 0],
      [0, 2, 0],
      [1, 0, 0],
    ],
  };
  outline.data.segmentation = lesion;
  store.addAnnotation(outline);
  const contour = { annotationUID: 'outline' };
  expect(left.list('contour').map((row) => row.target)).toEqual([contour]);
  left.scope.exclude(contour);
  expect(left.list('contour')).toEqual([]);
  expect(left.inspect(lesion).eligible).toBe(true);
  expect(right.list('contour')).toHaveLength(1);
});

it('keeps the sole eligible selection and never redirects or revives the brush', () => {
  segmentation.addSegmentations([maskInput(), maskInput('other')]);
  // Two masks arrived together, so neither viewport has a target yet.
  expect(left.activeSegmentationId).toBeUndefined();
  left.scope.exclude({ segmentationId: 'other' });
  expect(left.activeSegmentationId).toBe('liver');
  right.configure({ activeSegmentationId: 'liver' });
  right.scope.exclude(mask);
  expect(right.activeSegmentationId).toBeUndefined();
  right.scope.reset(mask);
  expect(right.activeSegmentationId).toBeUndefined();
  expect(right.list('segmentation')).toHaveLength(2);
  expect(left.activeSegmentationId).toBe('liver');
});

it('returns to the initial scope with its starting exception and keeps other settings', () => {
  display.addScopeKey('reader', {
    annotation: (item, name) => item.data.reviewer === name,
  });
  initializeScope({
    annotation: { displaySet: 'same' },
    where: { reader: 'alice' },
    exclude: [b],
  });
  const freshViewport = pane('fresh');
  const view = context.forViewport(freshViewport);
  store.addAnnotations([record('a'), record('b'), record('c', 'bob')]);
  const liver = addMask();
  const initial = {
    annotation: { displaySet: 'same' },
    segmentation: { dimensionGroup: 'same' },
    where: { reader: 'alice' },
    exclude: [b],
  };
  expect(view.scope.get()).toEqual(initial);
  expect(view.inspect(b)).toMatchObject({
    eligible: false,
    scopeKey: 'exclude',
  });
  expect(view.inspect(c)).toMatchObject({
    eligible: false,
    scopeKey: 'reader',
  });
  // Viewports created before initialization keep the built-in rules.
  expect(left.scope.get()).toEqual({ ...builtIn, exclude: [] });

  const local = liver.display.forViewport(freshViewport);
  view.configure({ editing: false });
  local.setVisible(false);
  local.setRepresentation('Contour');
  annotation.get('a').display.forViewport(freshViewport).setStyle({
    color: 'red',
  });
  view.scope.configure({ annotation: {}, where: null });
  view.scope.exclude(a);
  expect(view.scope.reset(b)).toBe(true);
  expect(view.inspect(b).eligible).toBe(true);
  expect(view.inspect(c).eligible).toBe(true);

  expect(view.scope.reset()).toBe(true);
  expect(view.scope.get()).toEqual(initial);
  expect(view.inspect(a).eligible).toBe(true);
  expect(view.inspect(b).eligible).toBe(false);
  expect(view.inspect(c).scopeKey).toBe('reader');
  expect(view.editing).toBe(false);
  expect(local.visible).toBe(false);
  expect(view.snapshot().overrides).toEqual(
    expect.arrayContaining([
      { target: mask, visible: false, representation: 'Contour' },
      { target: a, style: { color: 'red' } },
    ])
  );
  expect(view.scope.reset()).toBe(false);
});

it('validates targets and keeps scope changes out of configure', () => {
  addMask();
  expect(() => left.scope.exclude({ collectionId: 'default' })).toThrow();
  expect(() => left.scope.exclude({ ...lesion, label: 'Lesion' })).toThrow();
  expect(() => left.scope.exclude()).toThrow();
  expect(() => left.scope.reset(undefined)).toThrow(/reset\(\)/);
  expect(() => left.scope.configure({ exclude: [mask] })).toThrow(
    /scope\.exclude/
  );
  expect(() => left.scope.configure({ measurement: {} })).toThrow(
    /Unknown display scope/
  );
  expect(() => left.configure({ scope: { segmentation: {} } })).toThrow(
    /view\.scope\.configure/
  );
  expect(left.scope.get()).toEqual({ ...builtIn, exclude: [] });
});

it('refuses a whole batch and publishes nothing', () => {
  addMask();
  store.addAnnotation(record('a'));
  const before = [left.snapshot(), right.snapshot()];
  const changes = watchChanges();
  try {
    const refused = batch(() => {
      left.scope.exclude(mask);
      left.scope.configure({ annotation: {} });
      right.configure({ activeSegmentationId: 'missing' });
    });
    expect(refused).toMatchObject({ ok: false, reason: 'noTarget' });
    expect(() =>
      batch(() => {
        right.scope.exclude(a);
        left.scope.exclude({ collectionId: 'default' });
      })
    ).toThrow();
    expect(() =>
      batch(() => {
        right.scope.exclude(a);
        annotation.get('a').lock();
      })
    ).toThrow(/separate batches/);
    expect([left.snapshot(), right.snapshot()]).toEqual(before);
    expect(changes.seen).toEqual([]);
  } finally {
    changes.stop();
  }
});

it('publishes one change per viewport for a batch of scope and pane settings', () => {
  addMask();
  store.addAnnotation(record('a'));
  const leftRefresh = jest.fn();
  const rightRefresh = jest.fn();
  const stops = [left.subscribe(leftRefresh), right.subscribe(rightRefresh)];
  const changes = watchChanges();
  try {
    const result = batch(() => {
      left.configure({ editing: false });
      left.scope.configure({
        segmentation: { displaySet: 'same', dimensionGroup: 'same' },
      });
      left.scope.exclude(a);
      right.scope.exclude(mask);
      right.scope.exclude(a);
    });
    expect(result).toEqual({ ok: true, changed: true });
    expect(changes.seen.sort()).toEqual(['left', 'right']);
    expect(leftRefresh).toHaveBeenCalledTimes(1);
    expect(rightRefresh).toHaveBeenCalledTimes(1);
    expect(left.editing).toBe(false);
    expect(left.scope.get().exclude).toEqual([a]);
    expect(right.scope.get().exclude).toEqual([mask, a]);
  } finally {
    changes.stop();
    for (const stop of stops) stop();
  }
});

it('restores saved snapshots that contain a scope', () => {
  store.addAnnotation(record('a'));
  addMask();
  left.scope.configure({ annotation: { dimensionGroup: 'same' } });
  left.scope.exclude(a);
  left.scope.exclude(lesion);
  const saved = JSON.parse(JSON.stringify(left.snapshot()));
  expect(saved.scope).toEqual({
    annotation: { dimensionGroup: 'same' },
    segmentation: { dimensionGroup: 'same' },
    exclude: [a, lesion],
  });
  expect(right.restore(saved)).toBe(true);
  expect(right.snapshot()).toEqual(saved);
  expect(right.scope.get()).toEqual(saved.scope);
  expect(right.inspect(lesion).eligible).toBe(false);
  // A layout written by hand names its items by ID.
  expect(left.restore({ scope: { segmentation: {}, exclude: [mask] } })).toBe(
    true
  );
  expect(left.scope.get()).toEqual({
    annotation: builtIn.annotation,
    segmentation: {},
    exclude: [mask],
  });
  expect(left.inspect(lesion)).toMatchObject({
    eligible: false,
    scopeKey: 'exclude',
  });
  expect(() =>
    left.restore({ scope: { exclude: [{ collectionId: 'default' }] } })
  ).toThrow();
});

it('keeps a dropped starting exception and condition out of a restored layout', () => {
  display.addScopeKey('reader', {
    annotation: (item, name) => item.data.reviewer === name,
  });
  display.addScopeKey('signed', {
    annotation: (item, value) => (item.data.signed ?? true) === value,
  });
  initializeScope({ where: { reader: 'alice', signed: true }, exclude: [a] });
  store.addAnnotations([record('a'), record('b', 'bob')]);
  const first = context.forViewport(pane('first'));
  const second = context.forViewport(pane('second'));
  first.scope.reset(a);
  first.scope.configure({ where: { reader: null } });
  const saved = JSON.parse(JSON.stringify(first.snapshot()));
  expect(saved.scope).toEqual({
    ...builtIn,
    where: { signed: true, reader: null },
    exclude: [],
  });
  expect(second.restore(saved)).toBe(true);
  expect(second.scope.get()).toEqual({
    ...builtIn,
    where: { signed: true },
    exclude: [],
  });
  expect(second.inspect(a).eligible).toBe(true);
  expect(second.inspect(b).eligible).toBe(true);
  expect(second.snapshot()).toEqual(saved);
  expect(second.restore(saved)).toBe(false);

  first.scope.configure({ where: null });
  const effective = JSON.parse(JSON.stringify(first.snapshot('effective')));
  expect(effective.scope).toEqual({ ...builtIn, where: null, exclude: [] });
  expect(second.restore(effective)).toBe(true);
  expect(second.scope.get()).toEqual({ ...builtIn, exclude: [] });

  // A layout saved before this record still applies over the initial scope.
  const { annotation: measurements, segmentation: masksRule } = saved.scope;
  expect(
    second.restore({
      scope: { annotation: measurements, segmentation: masksRule },
    })
  ).toBe(true);
  expect(second.scope.get()).toEqual({
    ...builtIn,
    where: { reader: 'alice', signed: true },
    exclude: [a],
  });
});

describe('a preview', () => {
  const target = { segmentationId: 'mask', segmentIndex: 2 };
  const imageId = 'mask-frame';
  let viewport, peer, other;
  beforeEach(() => {
    const scalarData = new Uint8Array([1, 0, 2, 0]);
    const pixels = utilities.VoxelManager.createImageVoxelManager({
      width: 2,
      height: 2,
      scalarData,
      numberOfComponents: 1,
    });
    cache.putImageSync(imageId, {
      imageId,
      width: 2,
      height: 2,
      voxelManager: pixels,
      sizeInBytes: 4,
      getPixelData: () => scalarData,
    });
    segmentation.addSegmentations([
      {
        segmentationId: 'mask',
        activeSegmentIndex: 2,
        segments: { 1: {}, 2: {} },
        representation: {
          type: 'Labelmap',
          data: { imageIds: [imageId], referencedImageIds: ['image'] },
        },
      },
    ]);
    viewport = {
      id: 'axial',
      renderingEngineId: 'first',
      getViewReference: () => ({
        FrameOfReferenceUID: 'frame',
        displaySetId: 'image',
        dimensionGroupNumber: 20,
        sliceIndex: 4,
      }),
      setViewReference: jest.fn(),
      isReferenceViewable: () => true,
    };
    peer = { ...viewport, renderingEngineId: 'second' };
    other = context.forViewport(peer);
    for (const view of [context.forViewport(viewport), other])
      view.configure({ activeSegmentationId: 'mask' });
    const draft = draftFor({ viewport, target, imageId, pixels });
    draft.memo.voxelManager.setAtIndex(1, 2);
  });
  afterEach(() => {
    masks.resetState();
    cache.purgeCache();
  });

  it('follows its segmentation out of a viewport and stays out until it is selected again', () => {
    expect(!!segmentation.getPreview(peer)).toBe(true);
    other.scope.exclude({ segmentationId: 'mask' });
    expect(segmentation.getPreview(peer)).toBeUndefined();
    other.scope.reset({ segmentationId: 'mask' });
    expect(segmentation.getPreview(peer)).toBeUndefined();
    other.configure({ activeSegmentationId: 'mask' });
    expect(!!segmentation.getPreview(peer)).toBe(true);
  });
});
