import SegmentSelectTool from '../src/tools/segmentation/SegmentSelectTool';
import * as border from '../src/utilities/segmentation/getSegmentIndexAtLabelmapBorder';
import * as inside from '../src/utilities/segmentation/getSegmentIndexAtWorldPoint';
import {
  cache,
  volumeLoader,
  eventTarget,
  utilities,
} from '@cornerstonejs/core';
import {
  Enums,
  annotation,
  segmentation,
  context,
  collections,
  batch,
  unload,
  display,
} from '../src';
import { resetDisplay, releaseDisplay } from '../src/display';
import { getStyleProperty } from '../src/stateManagement/annotation/config/helpers';
import { styleFor } from '../src/display/settings';
import { getActiveSegmentation } from '../src/stateManagement/segmentation/getActiveSegmentation';
import { getEntry } from '../src/stateManagement/records';

const mask = { segmentationId: 'organs' };
const liver = { ...mask, segmentIndex: 1 };
const uid = 'L';
const history = utilities.HistoryMemo.DefaultHistoryMemo;
function pane(id) {
  return {
    id,
    type: 'planar',
    renderingEngineId: 'engine',
    element: document.createElement('div'),
    getFrameOfReferenceUID: () => 'frame',
    getViewReference: () => ({
      FrameOfReferenceUID: 'frame',
      displaySetId: 'ct',
    }),
    getDisplaySets: () => [{ displaySetId: 'ct' }],
  };
}
function add(id = mask.segmentationId, extras = {}) {
  segmentation.addSegmentations([
    {
      segmentationId: id,
      source: { FrameOfReferenceUID: 'frame', displaySetId: 'ct' },
      segments: {
        1: { label: 'liver', color: [0, 0, 255, 255] },
        2: { label: 'kidney' },
      },
      representation: { type: 'Labelmap', data: { imageIds: [] } },
      ...extras,
    },
  ]);
  return segmentation.get(id);
}
function length() {
  annotation.state.addAnnotation({
    annotationUID: uid,
    metadata: { toolName: 'Length', FrameOfReferenceUID: 'frame' },
    data: {
      handles: {
        points: [
          [1, 0, 0],
          [2, 2, 0],
        ],
      },
    },
  });
  return annotation.get(uid);
}
let a, b, left, right;
beforeEach(() => {
  a = pane('left');
  b = pane('right');
  left = context.forViewport(a);
  right = context.forViewport(b);
});
afterEach(() => resetDisplay());

it('selects the single eligible segmentation in each viewport and keeps its lifetime', () => {
  const first = add();
  expect(left.list('segmentation')).toHaveLength(1);
  expect(left.activeSegmentationId).toBe('organs');
  expect(getActiveSegmentation(a).segmentationId).toBe('organs');
  add('other');
  expect(left.activeSegmentationId).toBe('organs');
  expect(right.activeSegmentationId).toBe('organs');
  right.configure({ activeSegmentationId: 'other' });
  expect(right.activeSegmentationId).toBe('other');
  first.display.setVisible(false);
  expect(left.activeSegmentationId).toBe('organs');
  expect(left.check('paint', liver)).toMatchObject({
    allowed: false,
    reason: 'hidden',
  });
  left.configure({ activeSegmentationId: undefined });
  expect(left.activeSegmentationId).toBeUndefined();
  first.display.setVisible(true);
  left.configure({ activeSegmentationId: 'organs' });
  const saved = JSON.parse(JSON.stringify(left.snapshot()));
  unload(mask);
  add();
  expect(left.activeSegmentationId).toBeUndefined();
  expect(right.restore(saved)).toBe(false);
  expect(right.activeSegmentationId).toBe('other');
});

it('chooses at pane initialization or scope commit, never during a read', () => {
  left.configure({ collections: { reader: 'edit' } });
  add();
  const late = context.forViewport(pane('late'));
  expect(late.snapshot().activeSegmentationId).toBe('organs');
  const observed = [];
  const changed = ({ detail }) => {
    if (detail.viewportId === a.id)
      observed.push(left.snapshot().activeSegmentationId);
  };
  eventTarget.addEventListener(Enums.Events.DISPLAY_MODIFIED, changed);
  try {
    const refused = batch(() => {
      left.configure({ collections: { default: 'edit' } });
      right.configure({ activeSegmentationId: 'missing' });
    });
    expect(refused.ok).toBe(false);
    expect(left.snapshot().activeSegmentationId).toBeUndefined();
    expect(observed).toHaveLength(0);

    batch(() => {
      left.configure({ collections: { default: 'edit' } });
      expect(left.activeSegmentationId).toBeUndefined();
      expect(left.snapshot().activeSegmentationId).toBeUndefined();
    });
    expect(observed).toEqual(['organs']);
    const saved = left.snapshot();
    expect(left.activeSegmentationId).toBe('organs');
    expect(left.snapshot()).toEqual(saved);
    expect(observed).toHaveLength(1);
  } finally {
    eventTarget.removeEventListener(Enums.Events.DISPLAY_MODIFIED, changed);
  }
});

it('counts eligible segmentations before visibility, independently of arrival order', () => {
  const rows = ['first', 'second'].map((segmentationId, i) => ({
    segmentationId,
    collectionId: i ? 'reader' : 'default',
    visible: i === 0,
    source: { FrameOfReferenceUID: 'frame', displaySetId: 'ct' },
    representation: { type: 'Labelmap', data: { imageIds: [] } },
  }));
  left.configure({ collections: { '*': 'edit' } });
  segmentation.addSegmentations(rows);
  expect(left.activeSegmentationId).toBeUndefined();
  const late = context.forViewport(pane('late'));
  expect(late.activeSegmentationId).toBe('first');
  expect(right.activeSegmentationId).toBe('first');
  segmentation.get('second').display.setVisible(true);
  segmentation.get('first').display.setVisible(false);
  expect(left.activeSegmentationId).toBeUndefined();
  expect(right.activeSegmentationId).toBe('first');
  left.configure({ collections: { reader: 'view' } });
  expect(left.activeSegmentationId).toBe('second');
  expect(
    left.check('paint', { segmentationId: 'second', segmentIndex: 1 })
  ).toMatchObject({ allowed: false });
});

it.each([undefined, 'effective'])(
  'distinguishes a layout saved before loading masks from an explicit clear (%s)',
  (mode) => {
    const save = () => JSON.parse(JSON.stringify(left.snapshot(mode)));
    const initial = save();
    left.configure({ activeSegmentationId: undefined });
    const cleared = save();
    left.restore(initial);
    right.restore(cleared);
    add();
    expect(left.activeSegmentationId).toBe('organs');
    expect(right.activeSegmentationId).toBeUndefined();
    left.restore(cleared);
    right.restore(initial);
    expect(left.activeSegmentationId).toBeUndefined();
    expect(right.activeSegmentationId).toBe('organs');
  }
);

it('preserves an explicit clear, exclusion and removal without redirecting the brush', () => {
  left.configure({ activeSegmentationId: undefined });
  add();
  expect(left.activeSegmentationId).toBeUndefined();
  expect(right.activeSegmentationId).toBe('organs');
  right.configure({ activeSegmentationId: undefined });
  const saved = JSON.parse(JSON.stringify(right.snapshot()));
  right.configure({ activeSegmentationId: 'organs' });
  right.restore(saved);
  expect(right.activeSegmentationId).toBeUndefined();
  left.configure({ activeSegmentationId: 'organs' });
  right.configure({ activeSegmentationId: 'organs' });
  add('other');
  left.scope.exclude(mask);
  expect(left.activeSegmentationId).toBeUndefined();
  unload(mask);
  expect(right.activeSegmentationId).toBeUndefined();
  expect(left.activeSegmentationId).toBeUndefined();
});

it.each([undefined, 'effective'])(
  'restores a pending exclusion alongside a live edit target (%s)',
  (mode) => {
    add();
    const pending = { segmentationId: 'not-loaded-yet' };
    left.configure({ activeSegmentationId: 'organs' });
    left.scope.exclude(pending);
    const snap = JSON.parse(JSON.stringify(left.snapshot(mode)));
    left.configure({ editing: false });
    left.scope.reset(pending);
    expect(left.restore(snap)).toBe(true);
    expect(left.editing).toBe(true);
    expect(left.activeSegmentationId).toBe('organs');
    expect(left.snapshot(mode)).toEqual(snap);
    add(pending.segmentationId);
    expect(left.inspect(pending).eligible).toBe(false);
    expect(right.inspect(pending).eligible).toBe(true);
  }
);

it.each([undefined, 'effective'])(
  'skips deleted targets and restores surviving settings (%s)',
  (mode) => {
    add();
    add('other');
    length().display.forViewport(a).setVisible(false);
    segmentation
      .get('organs')
      .segment(1)
      .display.forViewport(a)
      .setVisible(false);
    left.configure({ editing: false });
    left.scope.exclude(liver);
    const saved = JSON.parse(JSON.stringify(left.snapshot(mode)));
    const original = JSON.stringify(saved);
    unload(mask);
    expect(right.restore(saved)).toBe(true);
    expect(right.editing).toBe(false);
    expect(right.inspect({ annotationUID: uid }).visible).toBe(false);
    expect(right.snapshot().scope.exclude).toBeUndefined();
    expect(right.activeSegmentationId).toBeUndefined();
    expect(JSON.stringify(saved)).toBe(original);
    add();
    expect(right.inspect(liver).visible).toBe(true);
    expect(right.restore(saved)).toBe(false);
  }
);

it.each([undefined, 'effective'])(
  'keeps a pending selection alongside a loaded annotation (%s)',
  (mode) => {
    length();
    const target = { annotationUID: uid };
    const pending = { segmentationId: 'later' };
    left.restore({
      activeSegmentationId: 'later',
      editing: false,
      overrides: [{ target, visible: false }],
    });
    const saved = JSON.parse(JSON.stringify(left.snapshot(mode)));
    const refused = jest.fn();
    eventTarget.addEventListener(Enums.Events.CHANGE_REFUSED, refused);
    try {
      // The first effective restore materializes inherited defaults locally.
      expect(left.restore(saved)).toBe(mode === 'effective');
      expect(left.restore(saved)).toBe(false);
      expect(right.restore(saved)).toBe(true);
      expect(right.inspect(target).visible).toBe(false);
      expect(refused).not.toHaveBeenCalled();
      left.configure({ activeSegmentationId: undefined });
      const clear = left.snapshot();
      const rollback = batch(() => {
        left.restore(saved);
        right.configure({ activeSegmentationId: 'missing' });
      });
      expect(rollback.ok).toBe(false);
      expect(left.snapshot()).toEqual(clear);
      expect(right.configure({ activeSegmentationId: 'later' })).toBe(false);
      refused.mockClear();
      add('later');
      expect(left.activeSegmentationId).toBeUndefined();
      expect(right.activeSegmentationId).toBe('later');
      expect(
        right.check('paint', { ...pending, segmentIndex: 1 }).allowed
      ).toBe(false);
      expect(right.restore(right.snapshot())).toBe(false);
      expect(refused).not.toHaveBeenCalled();
      // An older snapshot without the lifetime cannot pick the loaded mask.
      expect(left.restore(saved)).toBe(false);
      expect(refused).toHaveBeenCalledTimes(1);
      expect(left.activeSegmentationId).toBeUndefined();
    } finally {
      eventTarget.removeEventListener(Enums.Events.CHANGE_REFUSED, refused);
    }
  }
);

it('compares exclusions by membership when restoring across delete and undo', () => {
  length();
  add();
  const target = { annotationUID: uid };
  const kidney = { ...mask, segmentIndex: 2 };
  for (const item of [target, liver, kidney]) left.scope.exclude(item);
  history.clear();
  const remove = () =>
    annotation.state.removeAnnotation(uid, {
      viewport: b,
      recordHistory: true,
    });
  const apply = (exclude) => {
    const saved = left.snapshot();
    return left.restore({ ...saved, scope: { ...saved.scope, exclude } });
  };
  remove();
  // The layout keeps the deleted annotation while Undo can bring it back.
  expect(left.scope.get().exclude).toEqual([liver, kidney]);
  expect(left.snapshot().scope.exclude).toEqual([target, liver, kidney]);
  const notify = jest.fn();
  const stop = left.subscribe(notify);
  try {
    expect(apply([kidney, target, liver, kidney])).toBe(false);
    expect(notify).not.toHaveBeenCalled();
  } finally {
    stop();
  }
  expect(history.undo()).toBe(true);
  expect(left.inspect(target).eligible).toBe(false);
  expect(right.inspect(target).eligible).toBe(true);
  remove();
  expect(apply([kidney])).toBe(true);
  expect(history.undo()).toBe(true);
  expect(left.inspect(target).eligible).toBe(true);
});

it('keeps a pending eye and style through JSON before and after the target loads', () => {
  add();
  const id = { annotationUID: uid };
  left.restore({
    activeSegmentationId: 'organs',
    overrides: [{ target: id, visible: false, style: { color: 'red' } }],
  });
  const saved = JSON.parse(JSON.stringify(left.snapshot()));
  const refusal = jest.fn();
  eventTarget.addEventListener(Enums.Events.CHANGE_REFUSED, refusal);
  try {
    expect(left.restore(saved)).toBe(false);
    const recreated = context.forViewport(pane('recreated'));
    expect(recreated.restore(saved)).toBe(true);
    expect(recreated.activeSegmentationId).toBe('organs');
    length();
    expect(recreated.inspect(id).visible).toBe(false);
    expect(right.inspect(id).visible).toBe(true);
    expect(right.restore(saved)).toBe(true);
    expect(right.inspect(id).visible).toBe(false);
    expect(right.snapshot().overrides).toEqual(saved.overrides);
    expect(refusal).not.toHaveBeenCalled();
  } finally {
    eventTarget.removeEventListener(Enums.Events.CHANGE_REFUSED, refusal);
  }
});

it.each([
  [
    'a restore of the same layout',
    (view) => view.restore(view.snapshot()),
    true,
  ],
  ['another exclusion', (view) => view.scope.exclude(liver), true],
  ['a reset of another target', (view) => view.scope.reset(liver), true],
  ['a rule change', (view) => view.scope.configure({ annotation: {} }), true],
  [
    'a reset of the deleted target',
    (view) => view.scope.reset({ annotationUID: uid }),
    false,
  ],
  ['a reset of the whole scope', (view) => view.scope.reset(), false],
])(
  'after %s, Undo of a deletion keeps its exclusion: %s',
  (_, change, kept) => {
    length();
    add();
    const target = { annotationUID: uid };
    left.scope.exclude(target);
    history.clear();
    annotation.state.removeAnnotation(uid, {
      viewport: b,
      recordHistory: true,
    });
    change(left);
    expect(history.undo()).toBe(true);
    expect(left.inspect(target).eligible).toBe(!kept);
    expect(right.inspect(target).eligible).toBe(true);
  }
);

it.each(['remove', 'unload'])(
  'selects a lone remaining mask only in never-selected panes after %s',
  (action) => {
    add('other');
    add();
    const undecided = context.forViewport(pane('late'));
    right.configure({ activeSegmentationId: undefined });
    expect(undecided.activeSegmentationId).toBeUndefined();
    if (action === 'remove') segmentation.removeSegmentation('other');
    else unload({ segmentationId: 'other' });
    expect(undecided.activeSegmentationId).toBe('organs');
    expect(right.activeSegmentationId).toBeUndefined();
    expect(left.activeSegmentationId).toBeUndefined();
  }
);

it('defers the first viewport registration inside a batch until successful commit', () => {
  add();
  const fresh = pane('inside');
  let view;
  const changed = jest.fn();
  const listener = ({ detail }) => {
    if (detail.viewportId === fresh.id) changed();
  };
  eventTarget.addEventListener(Enums.Events.DISPLAY_MODIFIED, listener);
  try {
    const refused = batch(() => {
      view = context.forViewport(fresh);
      expect(view.snapshot().activeSegmentationId).toBeUndefined();
      view.configure({ activeSegmentationId: 'missing' });
    });
    expect(refused.ok).toBe(false);
    expect(view.activeSegmentationId).toBeUndefined();
    expect(changed).not.toHaveBeenCalled();
    batch(() => {
      view = context.forViewport(fresh);
      expect(view.activeSegmentationId).toBeUndefined();
    });
    expect(view.activeSegmentationId).toBe('organs');
    expect(changed).toHaveBeenCalledTimes(1);
  } finally {
    eventTarget.removeEventListener(Enums.Events.DISPLAY_MODIFIED, listener);
  }
});

it('preflights a stale layout without registering the new pane', () => {
  add();
  const saved = left.snapshot();
  segmentation.removeSegmentation('organs');
  add();
  const fresh = pane('stale');
  let view;
  const result = batch(() => {
    view = context.forViewport(fresh);
    view.restore(saved);
  });
  expect(result).toMatchObject({ ok: false, reason: 'noTarget' });
  expect(view.activeSegmentationId).toBeUndefined();
  expect(context.forViewport(fresh).activeSegmentationId).toBe('organs');
});

it('publishes a first configuration with the settled selection exactly once', () => {
  add();
  const fresh = pane('first');
  let view;
  const events = [];
  const listener = ({ detail }) => {
    if (detail.viewportId === fresh.id)
      events.push([view.editing, view.activeSegmentationId]);
  };
  eventTarget.addEventListener(Enums.Events.DISPLAY_MODIFIED, listener);
  try {
    batch(() => {
      view = context.forViewport(fresh);
      view.configure({ editing: false });
    });
    expect(events).toEqual([[false, 'organs']]);
  } finally {
    eventTarget.removeEventListener(Enums.Events.DISPLAY_MODIFIED, listener);
  }
});

it.each([
  [{ identities: {}, overrides: [null] }, /settings object|override/i],
  [{ identities: {}, overrides: [{ target: null }] }, /target/i],
  [{ identities: {}, overrides: {} }, /list of target settings/],
  [{ identities: {}, scope: { exclude: {} } }, /list of finding targets/],
  [{ identities: null }, /identit/i],
  [{ identities: { 's:organs': 123 } }, /identit/i],
])(
  'validates malformed snapshots before checking lifetimes (%j)',
  (invalid, message) => {
    left.configure({ editing: false });
    const before = left.snapshot();
    expect(() => left.restore(invalid)).toThrow(message);
    expect(left.snapshot()).toEqual(before);
  }
);

it.each(['selection', 'exclusion', 'override'])(
  'refuses the whole serialized snapshot when a saved %s refers to a replacement',
  (choice) => {
    const organs = add();
    add('other');
    const item = length();
    item.display.forViewport(a).setVisible(false);
    left.configure({ editing: false });
    if (choice === 'selection') {
      left.configure({ activeSegmentationId: 'organs' });
    } else if (choice === 'exclusion') {
      left.scope.exclude(mask);
    } else {
      // Isolate the stale override from the automatically selected parent.
      left.configure({ activeSegmentationId: undefined });
      organs.segment(1).display.forViewport(a).setVisible(false);
    }
    const saved = JSON.parse(JSON.stringify(left.snapshot()));
    expect(right.restore(saved)).toBe(true);
    expect(right.snapshot()).toEqual(saved);
    unload(mask);
    add();
    right.restore({});
    right.configure({ activeSegmentationId: 'other' });
    const before = right.snapshot();
    const notify = jest.fn();
    const stop = right.subscribe(notify);
    const refused = jest.fn();
    eventTarget.addEventListener(Enums.Events.CHANGE_REFUSED, refused);
    try {
      expect(right.restore(saved)).toBe(false);
      expect(right.snapshot()).toEqual(before);
      expect(notify).not.toHaveBeenCalled();
      expect(refused).toHaveBeenCalledTimes(1);
      expect(refused.mock.calls[0][0].detail).toMatchObject({
        reason: 'noTarget',
        target: choice === 'override' ? liver : mask,
        viewportId: b.id,
        renderingEngineId: b.renderingEngineId,
      });
    } finally {
      eventTarget.removeEventListener(Enums.Events.CHANGE_REFUSED, refused);
      stop();
    }
  }
);

it('refuses a cross-viewport batch if a captured item has been replaced', () => {
  const item = length();
  add();
  right.scope.exclude(mask);
  const saved = right.snapshot('effective');
  unload(mask);
  add();
  const before = right.snapshot();
  const result = batch(() => {
    item.display.forViewport(a).setVisible(false);
    right.restore(saved);
  });
  expect(result).toEqual({ ok: false, reason: 'noTarget', target: mask });
  expect(left.inspect({ annotationUID: uid }).visible).toBe(true);
  expect(right.snapshot()).toEqual(before);
});

it('restores local exclusions on Undo only for the same item and presentation', () => {
  const target = { annotationUID: uid };
  length();
  add();
  left.scope.exclude(target);
  left.scope.exclude(mask);
  const remove = () =>
    annotation.state.removeAnnotation(uid, { recordHistory: true });
  remove();
  expect(left.scope.get().exclude).toEqual([mask]);
  expect(history.undo()).toBe(true);
  expect(left.inspect(target).eligible).toBe(false);
  expect(right.inspect(target).eligible).toBe(true);
  expect(left.scope.get().exclude).toEqual([target, mask]);
  expect(history.redo()).toBe(true);
  left.scope.reset();
  expect(history.undo()).toBe(true);
  expect(left.inspect(target).eligible).toBe(true);
  left.scope.exclude(target);
  remove();
  // A reset that changes nothing leaves the undo record intact.
  expect(left.scope.reset(mask)).toBe(false);
  history.undo();
  expect(left.inspect(target).eligible).toBe(false);
  remove();
  length();
  expect(left.inspect(target).eligible).toBe(true);
  expect(left.snapshot().scope.exclude).toBeUndefined();
});

describe.each(['eye', 'exclusion'])(
  'undo of a deleted segment hidden on the left by its %s',
  (form) => {
    function showOn(viewport, displaySetId) {
      viewport.getViewReference = () => ({
        FrameOfReferenceUID: 'frame',
        displaySetId,
      });
      viewport.getDisplaySets = () => [{ displaySetId }];
    }
    function hideOnLeft() {
      if (form === 'eye')
        segmentation
          .get('organs')
          .segment(1)
          .display.forViewport(a)
          .setVisible(false);
      else left.scope.exclude(liver);
    }
    let petLayout, ctLayout;
    beforeEach(() => {
      showOn(b, 'pet');
      add();
      expect(left.inspect(liver).visible).toBe(true);
      expect(right.inspect(liver).visible).toBe(true);
      petLayout = JSON.parse(JSON.stringify(right.snapshot()));
      hideOnLeft();
      expect(left.inspect(liver).visible).toBe(false);
      ctLayout = JSON.parse(JSON.stringify(left.snapshot()));
      history.clear();
      expect(segmentation.removeSegment('organs', 1)).toBe(true);
    });

    it('follows the PET presentation restored after a source switch', () => {
      showOn(a, 'pet');
      left.restore(petLayout);
      expect(left.snapshot()).toEqual(right.snapshot());
      expect(history.undo()).toBe(true);
      expect(left.inspect(liver)).toMatchObject({
        eligible: true,
        visible: true,
      });
      expect(right.inspect(liver)).toMatchObject({
        eligible: true,
        visible: true,
      });
      expect(left.snapshot()).toEqual(right.snapshot());
    });

    it('restores the local choice in the unchanged presentation', () => {
      expect(left.restore(left.snapshot())).toBe(false);
      expect(history.undo()).toBe(true);
      expect(left.inspect(liver).visible).toBe(false);
      expect(left.inspect(liver).eligible).toBe(form === 'eye');
      expect(right.inspect(liver).visible).toBe(true);
    });

    it('restores the local choice from the CT layout saved before the deletion', () => {
      showOn(a, 'pet');
      left.restore(petLayout);
      showOn(a, 'ct');
      expect(left.restore(ctLayout)).toBe(true);
      expect(history.undo()).toBe(true);
      expect(left.inspect(liver).visible).toBe(false);
      expect(left.inspect(liver).eligible).toBe(form === 'eye');
      expect(right.inspect(liver).visible).toBe(true);
    });

    it('keeps the local choice through an effective snapshot of the same layout', () => {
      const effective = JSON.parse(JSON.stringify(left.snapshot('effective')));
      left.restore(effective);
      expect(left.restore(effective)).toBe(false);
      expect(history.undo()).toBe(true);
      expect(left.inspect(liver).visible).toBe(false);
      expect(left.inspect(liver).eligible).toBe(form === 'eye');
    });

    it('never gives the choice to a new segment that reuses the index', () => {
      const saved = JSON.parse(JSON.stringify(left.snapshot()));
      expect(segmentation.addSegment('organs', { segmentIndex: 1 })).toBe(1);
      expect(left.inspect(liver)).toMatchObject({
        eligible: true,
        visible: true,
      });
      expect(left.snapshot().overrides).toBeUndefined();
      expect(left.snapshot().scope.exclude).toBeUndefined();
      // The saved layout names the deleted lifetime, so it is refused.
      expect(left.restore(saved)).toBe(false);
      // Undo frees the index again, and the first segment has its choice back.
      expect(history.undo()).toBe(true);
      expect(left.inspect(liver)).toBeUndefined();
      expect(history.undo()).toBe(true);
      expect(left.inspect(liver).visible).toBe(false);
      expect(left.inspect(liver).eligible).toBe(form === 'eye');
      expect(right.inspect(liver).visible).toBe(true);
    });

    it('carries the local choice to another viewport that restores the layout', () => {
      const saved = JSON.parse(JSON.stringify(left.snapshot()));
      expect(right.restore(saved)).toBe(true);
      expect(right.snapshot()).toEqual(saved);
      expect(history.undo()).toBe(true);
      expect(right.inspect(liver).visible).toBe(false);
      expect(right.inspect(liver).eligible).toBe(form === 'eye');
      expect(left.inspect(liver).visible).toBe(false);
    });
  }
);

it.each(['Inside', 'Border'])(
  'picks the next visible overlapping layer in each viewport (%s)',
  (mode) => {
    const layers = {};
    const ids = ['organs-one', 'organs-two'];
    try {
      for (const id of ids) {
        const vol = volumeLoader.createLocalVolume(id, {
          dimensions: [3, 3, 1],
          spacing: [1, 1, 1],
          origin: [0, 0, 0],
          direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          scalarData: Uint8Array.of(0, 0, 0, 0, 1, 0, 0, 0, 0),
          metadata: { Modality: 'CT', FrameOfReferenceUID: 'frame' },
        });
        layers[id] = {
          labelmapId: id,
          volumeId: vol.volumeId,
          storageKind: 'volume',
        };
      }
      const organs = add('organs', {
        segments: { 1: {}, 2: {}, 3: {} },
        representation: {
          type: 'Labelmap',
          data: {
            primaryLabelmapId: ids[0],
            labelmaps: layers,
            segmentBindings: {
              1: { labelmapId: ids[0], labelValue: 1 },
              2: { labelmapId: ids[1], labelValue: 1 },
            },
          },
        },
      });
      for (const v of [a, b]) {
        v.worldToCanvas = ([x, y]) => [x, y];
        v.canvasToWorld = ([x, y]) => [x, y, 0];
        v.getRenderingEngine = () => ({ getViewports: () => [] });
        context.forViewport(v).configure({ activeSegmentationId: 'organs' });
      }
      const point = [1, 1, 0];
      const picker =
        mode === 'Inside'
          ? inside.getSegmentIndexAtWorldPoint
          : border.getSegmentIndexAtLabelmapBorder;
      const pick = (viewport) =>
        picker('organs', point, { viewport, searchRadius: 1 });
      const tool = new SegmentSelectTool({
        configuration: { mode, searchRadius: 1 },
      });
      tool.mode = 'Active';
      const target = segmentation.state.getSegmentation('organs');
      segmentation.segmentIndex.setActiveSegmentIndex('organs', 3);
      organs.segment(1).display.forViewport(a).setVisible(false);
      expect(pick(a)).toBe(2);
      expect(pick(b)).toBe(1);
      expect(inside.getSegmentIndexAtWorldPoint('organs', point)).toBe(1);
      organs.segment(2).lock();
      expect(pick(a)).toBe(2);
      tool._setActiveSegmentForType(target, point, a);
      expect(target.activeSegmentIndex).toBe(3);
      organs.segment(2).unlock();
      organs.segment(2).display.forViewport(a).setVisible(false);
      expect(pick(a)).toBeUndefined();
      tool._setActiveSegmentForType(target, point, a);
      expect(target.activeSegmentIndex).toBe(3);
      organs.segment(2).display.forViewport(a).setVisible(true);
      tool._setActiveSegmentForType(target, point, a);
      expect(target.activeSegmentIndex).toBe(2);
    } finally {
      cache.purgeCache();
    }
  }
);

it.each(['Inside', 'Border'])(
  'only selects a visible, editable segment in the originating viewport (%s)',
  (mode) => {
    const mask = add();
    const liver = mask.segment(1);
    const target = segmentation.state.getSegmentation('organs');
    const tool = new SegmentSelectTool({ configuration: { mode } });
    tool.mode = 'Active';
    const spy =
      mode === 'Inside'
        ? jest.spyOn(inside, 'getSegmentIndexAtWorldPoint').mockReturnValue(1)
        : jest
            .spyOn(border, 'getSegmentIndexAtLabelmapBorder')
            .mockReturnValue(1);
    const hover = (viewport) =>
      tool._setActiveSegmentForType(target, [0, 0, 0], viewport);
    a.getRenderingEngine = b.getRenderingEngine = () => ({
      getViewports: () => [],
    });
    try {
      segmentation.segmentIndex.setActiveSegmentIndex('organs', 2);
      left.configure({ activeSegmentationId: undefined });
      hover(a);
      expect(target.activeSegmentIndex).toBe(2);
      left.configure({ activeSegmentationId: 'organs' });
      right.configure({ activeSegmentationId: 'organs' });
      liver.display.forViewport(a).setVisible(false);
      hover(a);
      expect(target.activeSegmentIndex).toBe(2);
      liver.lock();
      hover(b);
      expect(target.activeSegmentIndex).toBe(2);
      liver.unlock();
      right.configure({ editing: false });
      hover(b);
      expect(target.activeSegmentIndex).toBe(2);
      right.configure({ editing: true });
      hover(b);
      expect(target.activeSegmentIndex).toBe(1);
      expect(liver.display.forViewport(a).visible).toBe(false);
    } finally {
      spy.mockRestore();
    }
  }
);

it('inherits per field across panes and preserves the parent eye, initial choices and later shared edits', () => {
  segmentation.setDefaultStyle('Labelmap', { fillAlpha: 0.3, color: 'pink' });
  const organs = add();
  const segment = organs.segment(1);
  expect(segment.display.getColor()).toEqual([0, 0, 255, 255]);
  const local = segment.display.forViewport(a);
  const peer = segment.display.forViewport(b);
  left.setDefaultStyle('Labelmap', { color: 'red', outlineWidth: 2 });
  expect(local.getColor()).toEqual([0, 0, 255, 255]);
  segment.display.setStyle({ color: 'orange' });
  local.setStyle({ fillAlpha: 0.6 });
  expect(local.getColor()).toEqual([255, 165, 0, 255]);
  expect(styleFor(a, getEntry(liver), 'Labelmap')).toMatchObject({
    color: 'orange',
    fillAlpha: 0.6,
    outlineWidth: 2,
  });
  local.setStyle({ color: 'blue' });
  segment.display.setStyle({ color: 'green' });
  expect(local.getColor()).toEqual([0, 0, 255, 255]);
  expect(peer.getColor()).toEqual([0, 128, 0, 255]);
  local.resetStyle('color');
  expect(local.getColor()).toEqual(peer.getColor());
  expect(local.getStyle('Labelmap').fillAlpha).toBe(0.6);
  local.resetStyle();
  segmentation.setDefaultStyle('Labelmap', { fillAlpha: 0.45 });
  expect(local.getStyle('Labelmap').fillAlpha).toBe(0.45);
  local.setVisible(true);
  segment.display.setVisible(false);
  organs.display.setVisible(false);
  expect(left.inspect(liver)).toMatchObject({ eye: true, visible: false });
  organs.display.forViewport(a).setVisible(true);
  expect(left.inspect(liver).visible).toBe(true);
  local.resetVisibility();
  expect(left.inspect(liver).eye).toBe(false);
  expect(right.inspect(liver).visible).toBe(false);
  expect(left.activeSegmentationId).toBe('organs');
  expect(history.canUndo).toBe(false);
});

it('keeps display color, flash and stored export color separate through Undo', () => {
  const segment = add().segment(1);
  const local = segment.display.forViewport(a);
  segment.display.setStyle({ color: 'orange' });
  const saved = left.snapshot();
  local.setHighlight({ color: 'white' });
  expect(styleFor(a, getEntry(liver), 'Labelmap').color).toBe('white');
  expect(local.getColor()).toEqual([255, 165, 0, 255]);
  expect(left.snapshot()).toEqual(saved);
  local.setHighlight(null);
  const stored = () => segmentation.state.getSegmentation('organs').segments[1];
  expect(stored().color).toEqual([0, 0, 255, 255]);
  expect(stored()).not.toHaveProperty('display');
  expect(
    segmentation.updateSegment(
      liver,
      { color: [8, 9, 10, 255] },
      { recordHistory: true }
    )
  ).toBe(true);
  expect(local.getColor()).toEqual([255, 165, 0, 255]);
  segment.display.resetStyle();
  expect(local.getColor()).toEqual([8, 9, 10, 255]);
  expect(history.undo()).toBe(true);
  expect(local.getColor()).toEqual([0, 0, 255, 255]);
});

it('sets the stroke, text and interaction feedback once, with explicit per-state overrides', () => {
  annotation.setDefaultStyle({ color: 'green' });
  annotation.setDefaultStyle('Length', { color: 'cyan' });
  const item = length();
  const color = (viewport, property, state) =>
    getStyleProperty(
      property,
      { viewport, annotationUID: uid, toolName: 'Length' },
      state
    );
  expect(color(a, 'textBoxColor', 'Selected')).toBe('cyan');
  item.display.setStyle({ color: 'red' });
  left.setDefaultStyle({ toolName: 'Length' }, { color: 'yellow' });
  for (const state of [undefined, 'Selected', 'Highlighted', 'Locked']) {
    expect(color(a, 'color', state)).toBe('red');
    expect(color(b, 'textBoxColor', state)).toBe('red');
  }
  const local = item.display.forViewport(a);
  local.setStyle({
    color: [1, 2, 3],
    colorSelected: 'purple',
    textBoxColor: 'white',
  });
  expect(color(a, 'color')).toBe('rgba(1, 2, 3, 1)');
  expect(color(a, 'color', 'Selected')).toBe('purple');
  expect(color(a, 'textBoxColor', 'Locked')).toBe('white');
  local.resetStyle();
  expect(color(a, 'textBoxColor', 'Selected')).toBe('red');
  expect(() => local.setStyle({ fillAlpha: 0.1 })).toThrow();
  expect(() =>
    collections.get('default').display.setStyle({ color: 'red' })
  ).toThrow();
  expect(item.display.setRepresentation).toBeUndefined();
  expect(annotation.state.getAnnotation(uid)).not.toHaveProperty('display');
});

it('removes only the chosen tool default and keeps following the parent style', () => {
  const tool = { toolName: 'Length' };
  const angle = { toolName: 'Angle' };
  const item = length().display.forViewport(a);
  item.setVisible(false);
  item.setStyle({ color: 'red' });
  annotation.setDefaultStyle({ lineDash: '1,1' });
  annotation.setDefaultStyle('Length', { lineDash: '2,2', lineWidth: 3 });
  left.setDefaultStyle(tool, { lineDash: '4,4', lineWidth: 5 });
  left.setDefaultStyle(angle, { color: 'orange' });
  right.setDefaultStyle(tool, { lineDash: '9,9' });
  expect(left.resetDefaultStyle(tool, 'lineDash')).toBe(true);
  expect(left.resetDefaultStyle(tool, 'lineDash')).toBe(false);
  expect(left.getDefaultStyle(tool)).toMatchObject({
    lineDash: '2,2',
    lineWidth: 5,
  });
  annotation.setDefaultStyle('Length', { lineDash: '6,3' });
  expect(left.getDefaultStyle(tool).lineDash).toBe('6,3');
  expect(right.getDefaultStyle(tool).lineDash).toBe('9,9');
  expect(annotation.resetDefaultStyle('Length', 'lineDash')).toBe(true);
  expect(annotation.resetDefaultStyle('Length', 'lineDash')).toBe(false);
  expect(left.getDefaultStyle(tool)).toMatchObject({
    lineDash: '1,1',
    lineWidth: 5,
  });
  expect(left.resetDefaultStyle(tool)).toBe(true);
  expect(left.resetDefaultStyle(tool)).toBe(false);
  expect(left.getDefaultStyle(tool).lineWidth).toBe(3);
  expect(annotation.resetDefaultStyle('Length')).toBe(true);
  expect(annotation.resetDefaultStyle('Length')).toBe(false);
  expect(annotation.resetDefaultStyle('*')).toBe(true);
  expect(left.getDefaultStyle(tool).lineDash).toBe('');
  expect(left.getDefaultStyle(angle).color).toBe('orange');
  expect(item.visible).toBe(false);
  expect(item.getStyle().color).toBe('red');
});

it('resets one renderer in a batch without flattening inherited fields', () => {
  const item = add().display.forViewport(a);
  item.setStyle({ outlineWidth: 8 }, 'Labelmap');
  item.setVisible(false);
  const initial = segmentation.getDefaultStyle('Labelmap');
  segmentation.setDefaultStyle('Contour', { outlineWidth: 7 });
  segmentation.setDefaultStyle('Labelmap', { fillAlpha: 0.4, outlineWidth: 6 });
  left.setDefaultStyle('Surface', { renderFullSurface: true });
  right.setDefaultStyle('Labelmap', { fillAlpha: 0.75 });
  const refresh = jest.fn();
  const stop = left.subscribe(refresh);
  expect(
    batch(() => {
      left.setDefaultStyle('Labelmap', { fillAlpha: 0.8, outlineWidth: 5 });
      left.resetDefaultStyle('Labelmap', 'fillAlpha');
    })
  ).toEqual({ ok: true, changed: true });
  expect(refresh).toHaveBeenCalledTimes(1);
  stop();
  expect(left.getDefaultStyle('Labelmap')).toMatchObject({
    fillAlpha: 0.4,
    outlineWidth: 5,
  });
  segmentation.setDefaultStyle('Labelmap', { fillAlpha: 0.25 });
  expect(left.getDefaultStyle('Labelmap').fillAlpha).toBe(0.25);
  expect(right.getDefaultStyle('Labelmap').fillAlpha).toBe(0.75);
  expect(segmentation.resetDefaultStyle('Labelmap', 'fillAlpha')).toBe(true);
  expect(segmentation.resetDefaultStyle('Labelmap', 'fillAlpha')).toBe(false);
  expect(left.getDefaultStyle('Labelmap').fillAlpha).toBe(initial.fillAlpha);
  expect(left.resetDefaultStyle('Labelmap')).toBe(true);
  expect(left.resetDefaultStyle('Labelmap')).toBe(false);
  expect(left.getDefaultStyle('Labelmap').outlineWidth).toBe(6);
  expect(segmentation.resetDefaultStyle('Labelmap')).toBe(true);
  expect(segmentation.resetDefaultStyle('Labelmap')).toBe(false);
  expect(left.getDefaultStyle('Labelmap')).toEqual(initial);
  expect(left.getDefaultStyle('Surface').renderFullSurface).toBe(true);
  expect(segmentation.getDefaultStyle('Contour').outlineWidth).toBe(7);
  expect(item.visible).toBe(false);
  expect(item.getStyle('Labelmap').outlineWidth).toBe(8);
  expect(left.snapshot().styles).toEqual({
    Surface: { renderFullSurface: true },
  });
});

it('resets a representation without changing the style or the other pane', () => {
  const organs = add();
  const local = organs.display.forViewport(a);
  left.configure({ defaultRepresentation: 'Labelmap' });
  organs.display.setRepresentation('Contour');
  expect(left.inspect(mask).representation).toBe('Contour');
  local.setStyle({ color: 'orange' });
  local.setRepresentation('Surface');
  expect(right.inspect(mask).representation).toBe('Contour');
  local.resetRepresentation();
  expect(left.inspect(mask).representation).toBe('Contour');
  organs.display.resetRepresentation();
  expect(left.inspect(mask).representation).toBe('Labelmap');
  expect(local.getStyle().color).toBe('orange');
  expect(organs.segment(1).display.setRepresentation).toBeUndefined();
  expect(() => organs.segment(0)).toThrow(/positive integer/i);
  expect(organs.segment(33)).toBeUndefined();
});

it('invalidates handles and serialized choices across ID reuse and refuses an entire stale batch', () => {
  const organs = add(),
    item = length(),
    old = organs.segment(1);
  const local = old.display.forViewport(a);
  local.setVisible(false);
  const snap = JSON.parse(JSON.stringify(left.snapshot()));
  expect(segmentation.removeSegment('organs', 1)).toBe(true);
  segmentation.addSegment('organs', { segmentIndex: 1, label: 'new' });
  expect(
    batch(() => {
      item.display.setVisible(false);
      local.setStyle({ color: 'yellow' });
    })
  ).toMatchObject({ ok: false, reason: 'noTarget' });
  expect(left.inspect({ annotationUID: uid }).eye).toBe(true);
  right.restore(snap);
  expect(right.inspect(liver).visible).toBe(true);
  expect(old.display.setVisible(false)).toBe(false);
  const localLength = item.display.forViewport(b);
  releaseDisplay(b);
  expect(localLength.setVisible(false)).toBe(false);
  expect(
    context.forViewport(pane('right')).inspect({ annotationUID: uid }).visible
  ).toBe(true);
});

it('notifies once after a compound update, even if an earlier subscriber throws', () => {
  const item = length();
  const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
  const refreshed = jest.fn();
  try {
    left.subscribe(() => {
      throw Error('bad listener');
    });
    left.subscribe(refreshed);
    const local = item.display.forViewport(a);
    expect(
      batch(() => {
        local.setVisible(false);
        local.setStyle({ color: 'green' });
      })
    ).toMatchObject({ ok: true, changed: true });
    expect(refreshed).toHaveBeenCalledTimes(1);
    expect(errors).toHaveBeenCalled();
  } finally {
    errors.mockRestore();
  }
});

it('checks creation without allocating collections and supports explicit initial eyes', () => {
  left.configure({ collections: { '*': 'edit' } });
  expect(left.check('create', { collectionId: 'missing' })).toEqual({
    allowed: true,
  });
  expect(collections.get('missing')).toBeUndefined();
  add('organs', { visible: false });
  expect(display.inspect(mask).eye).toBe(false);
});
