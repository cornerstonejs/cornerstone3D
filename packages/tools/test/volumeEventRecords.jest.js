import {
  Enums,
  eventTarget,
  triggerEvent,
  utilities,
} from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  Enums as ToolEnums,
  PlanarFreehandContourSegmentationTool,
  ReferenceCursors,
  removeTool,
  segmentation,
} from '../src';
import { allEntries, annotationList } from '../src/stateManagement/records';

// Each slice that arrives in a volume says that its voxels changed. The
// measurements on it are then outdated, and the outlines of segments are not.
// A structure set can have thousands of those.

jest.mock('../src/stateManagement/records', () => {
  const actual = jest.requireActual('../src/stateManagement/records');
  return { ...actual, allEntries: jest.fn(actual.allEntries) };
});

const { state } = annotation;
const history = utilities.HistoryMemo.DefaultHistoryMemo;
const CONTOUR = PlanarFreehandContourSegmentationTool.toolName;
const LIVER = { segmentationId: 'rt', segmentIndex: 1 };

function add(annotationUID, { toolName = 'Length', frame = 'body', ...data }) {
  state.addAnnotation({
    annotationUID,
    invalidated: false,
    metadata: { toolName, FrameOfReferenceUID: frame },
    data: { handles: { points: [[1, 2, 3]] }, cachedStats: {}, ...data },
  });

  return state.getAnnotation(annotationUID);
}

const addLength = (annotationUID, frame) => add(annotationUID, { frame });
const addContour = (annotationUID, frame) =>
  add(annotationUID, {
    toolName: CONTOUR,
    frame,
    segmentation: { ...LIVER },
    contour: {
      closed: true,
      polyline: [
        [0, 0, 1],
        [5, 0, 1],
        [5, 5, 1],
      ],
    },
  });

const addGuide = (annotationUID) =>
  add(annotationUID, { toolName: ReferenceCursors.toolName });

const sliceArrives = (frame = 'body') =>
  triggerEvent(eventTarget, Enums.Events.IMAGE_VOLUME_MODIFIED, {
    FrameOfReferenceUID: frame,
    volumeId: 'ct',
  });

/** Whether a slice that arrives now makes the annotation outdated. */
function isOutdatedByASlice(record) {
  record.invalidated = false;
  sliceArrives();
  return record.invalidated;
}

beforeEach(() => {
  addTool(PlanarFreehandContourSegmentationTool);
  addTool(ReferenceCursors);
  segmentation.addSegmentations([
    {
      segmentationId: 'rt',
      segments: { 1: {}, 2: {} },
      representation: {
        type: ToolEnums.SegmentationRepresentations.Contour,
        data: {},
      },
    },
  ]);
});

/** Closes a study. A guide belongs to its tool, which takes it away itself. */
function closeStudy() {
  state.removeAllAnnotations();
  segmentation.removeAllSegmentations();
  if (state.getAnnotation('guide')) {
    state.removeAnnotation('guide');
  }
}

afterEach(() => {
  closeStudy();
  history.clear();
  removeTool(PlanarFreehandContourSegmentationTool);
  removeTool(ReferenceCursors);
});

it('makes the measurements and guides of its frame outdated, not the outlines of segments', () => {
  const length = addLength('length');
  const head = addLength('head', 'head');
  const contour = addContour('contour');
  const guide = add('guide', { toolName: ReferenceCursors.toolName });
  const records = [length, head, contour, guide];
  const flags = () => records.map(({ invalidated }) => invalidated);

  sliceArrives('body');
  expect(flags()).toEqual([true, false, false, true]);

  sliceArrives('head');
  expect(flags()).toEqual([true, true, false, true]);
});

it('makes a measurement outdated again for every late slice', () => {
  const length = addLength('length');

  expect(isOutdatedByASlice(length)).toBe(true);
  expect(isOutdatedByASlice(length)).toBe(true);
});

it('leaves an annotation alone that says nothing about its freshness', () => {
  const length = addLength('length');
  delete length.invalidated;
  sliceArrives();

  expect('invalidated' in length).toBe(false);
});

it('follows an outline that leaves its segment, and one that joins a segment', () => {
  const report = (record) =>
    triggerEvent(eventTarget, ToolEnums.Events.ANNOTATION_MODIFIED, {
      annotation: record,
    });
  const leaving = addContour('leaving');
  const joining = add('joining', {
    toolName: 'PlanarFreehandROI',
    contour: { closed: true, polyline: [] },
  });
  expect(isOutdatedByASlice(leaving)).toBe(false);
  expect(isOutdatedByASlice(joining)).toBe(true);

  delete leaving.data.segmentation;
  joining.data.segmentation = { ...LIVER };
  expect(isOutdatedByASlice(leaving)).toBe(true);
  expect(isOutdatedByASlice(joining)).toBe(false);

  [leaving, joining].forEach(report);
  expect(isOutdatedByASlice(leaving)).toBe(true);
  expect(isOutdatedByASlice(joining)).toBe(false);

  leaving.data.segmentation = { ...LIVER };
  delete joining.data.segmentation;
  expect(isOutdatedByASlice(leaving)).toBe(false);
  expect(isOutdatedByASlice(joining)).toBe(true);
});

it('leaves a removed measurement alone, and finds it again after Undo', () => {
  const length = addLength('length');
  state.removeAnnotation('length', { recordHistory: true });
  expect(isOutdatedByASlice(length)).toBe(false);

  history.undo();
  expect(isOutdatedByASlice(state.getAnnotation('length'))).toBe(true);

  history.redo();
  expect(isOutdatedByASlice(length)).toBe(false);
});

it('leaves a removed measurement alone whose tool name was changed before', () => {
  const former = addLength('length');
  former.metadata.toolName = 'CustomLength';
  triggerEvent(eventTarget, ToolEnums.Events.ANNOTATION_MODIFIED, {
    annotation: former,
  });
  state.removeAnnotation('length');
  const current = addLength('length');

  sliceArrives();

  expect(former.invalidated).toBe(false);
  expect(current.invalidated).toBe(true);
});

it('leaves a measurement alone that an observer adds while the slice arrives', () => {
  const first = addLength('first');
  let second;
  onOutdated(first, () => (second ??= addLength('second')));

  sliceArrives();
  expect(first.invalidated).toBe(true);
  expect(second.invalidated).toBe(false);

  sliceArrives();
  expect(second.invalidated).toBe(true);
});

/** Calls back each time that a slice makes the annotation outdated. */
function onOutdated(record, callback) {
  let invalidated = false;
  Object.defineProperty(record, 'invalidated', {
    configurable: true,
    get: () => invalidated,
    set(value) {
      invalidated = value;
      if (value) {
        callback(record);
      }
    },
  });
}

it('goes through the annotations in their order, the guides last, as they were when the slice arrived', () => {
  const visited = [];
  const follow = (name, record) => onOutdated(record, () => visited.push(name));
  follow('guide', addGuide('guide'));
  const first = addLength('first');
  follow('former second', addLength('second'));
  follow('third', addLength('third'));
  let changed = false;
  onOutdated(first, () => {
    visited.push('first');
    if (changed) {
      return;
    }
    changed = true;
    state.removeAnnotation('second');
    state.removeAnnotation('guide');
    follow('new second', addLength('second'));
    follow('new guide', addGuide('guide'));
    visited.push('next slice');
    sliceArrives();
    visited.push('end of next slice');
  });

  sliceArrives();

  expect(visited).toEqual([
    'first',
    'next slice',
    'first',
    'third',
    'new second',
    'new guide',
    'end of next slice',
    'former second',
    'third',
    'guide',
  ]);
});

it('goes through two guides in their order', () => {
  const visited = [];
  const follow = (name, record) => onOutdated(record, () => visited.push(name));
  let changed = false;
  onOutdated(addGuide('first guide'), () => {
    visited.push('first guide');
    if (changed) {
      return;
    }
    changed = true;
    state.removeAnnotation('second guide');
    follow('new second guide', addGuide('second guide'));
    sliceArrives();
  });
  follow('second guide', addGuide('second guide'));
  follow('length', addLength('length'));

  sliceArrives();
  ['first guide', 'second guide'].forEach((uid) => state.removeAnnotation(uid));

  expect(visited).toEqual([
    'length',
    'first guide',
    'length',
    'first guide',
    'new second guide',
    'second guide',
  ]);
});

describe('a measurement that an application watches while it is removed', () => {
  /** Runs the callback at the first read of the property after the removal. */
  function onReadAfterRemoval(record, object, property, callback) {
    const value = object[property];
    let isRead = false;
    Object.defineProperty(object, property, {
      configurable: true,
      get() {
        if (!isRead && !state.getAnnotation(record.annotationUID)) {
          isRead = true;
          callback();
        }
        return value;
      },
    });
  }

  function addTwo() {
    const records = [addLength('stays'), addLength('removed')];
    sliceArrives();
    records.forEach((record) => (record.invalidated = false));
    return records;
  }

  it('is left alone by a slice that arrives at that moment', () => {
    const [stays, removed] = addTwo();
    onReadAfterRemoval(removed, removed.metadata, 'toolName', sliceArrives);
    state.removeAnnotation('removed');

    expect(stays.invalidated).toBe(true);
    expect(removed.invalidated).toBe(false);
  });

  it('is left alone by the next slice when the watcher fails', () => {
    const [stays, removed] = addTwo();
    onReadAfterRemoval(removed, removed.data, 'segmentation', () => {
      throw new Error('watcher');
    });
    expect(() => state.removeAnnotation('removed')).toThrow('watcher');
    sliceArrives();

    expect(stays.invalidated).toBe(true);
    expect(removed.invalidated).toBe(false);
  });
});

describe('a measurement whose results are read while it is added', () => {
  /** Adds a measurement. The first read of its results after it is stored runs
   * the callback: an application can have a getter there. */
  function addWithGetter(onRead) {
    const cachedStats = {};
    let isRead = false;
    state.addAnnotation({
      annotationUID: 'new',
      invalidated: false,
      metadata: { toolName: 'Length', FrameOfReferenceUID: 'body' },
      data: {
        handles: { points: [[1, 2, 3]] },
        get cachedStats() {
          if (!isRead && state.getAnnotation('new')) {
            isRead = true;
            onRead();
          }
          return cachedStats;
        },
      },
    });
  }

  it('is outdated by a slice that arrives at that moment', () => {
    addLength('length');
    sliceArrives();

    addWithGetter(sliceArrives);
    expect(state.getAnnotation('new').invalidated).toBe(true);
  });

  it('is outdated by the next slice when the read fails', () => {
    addLength('length');
    sliceArrives();

    const fail = () => {
      throw new Error('no results');
    };
    expect(() => addWithGetter(fail)).toThrow('no results');
    expect(isOutdatedByASlice(state.getAnnotation('new'))).toBe(true);
  });
});

it('follows a measurement to another frame of reference', () => {
  const length = addLength('length', 'head');
  expect(isOutdatedByASlice(length)).toBe(false);

  length.metadata.FrameOfReferenceUID = 'body';
  expect(isOutdatedByASlice(length)).toBe(true);

  length.metadata.FrameOfReferenceUID = 'head';
  expect(isOutdatedByASlice(length)).toBe(false);
});

it('finds a measurement that was removed and added again', () => {
  const length = addLength('length');
  state.removeAnnotation('length');
  const again = addLength('length');

  expect(isOutdatedByASlice(again)).toBe(true);
  expect(isOutdatedByASlice(length)).toBe(false);
});

describe('the list of the records', () => {
  /** The arrays, sets and maps that somebody goes through or copies. */
  function collectionsRead(act) {
    const prototypes = [Array, Set, Map].map((type) => type.prototype);
    const originals = prototypes.map((prototype) => prototype[Symbol.iterator]);
    const read = [];
    prototypes.forEach((prototype, i) => {
      prototype[Symbol.iterator] = function () {
        read.push(this);
        return originals[i].call(this);
      };
    });
    try {
      act();
    } finally {
      prototypes.forEach(
        (prototype, i) => (prototype[Symbol.iterator] = originals[i])
      );
    }
    return read;
  }

  it('is not made or copied again for each slice', () => {
    const length = addLength('length');
    addContour('contour');
    sliceArrives();
    const list = annotationList();
    allEntries.mockClear();

    for (let slice = 0; slice < 3; slice++) {
      const withTheLength = collectionsRead(sliceArrives).filter((read) =>
        [...read].some((item) => item === length)
      );
      expect(withTheLength).toHaveLength(1);
      expect(withTheLength[0]).toBe(list);
    }
    expect(allEntries).not.toHaveBeenCalled();
  });

  it.each([
    ['measurement', addLength],
    ['guide', addGuide],
  ])('has a new %s at the next slice, and none that was removed', (_, add) => {
    addLength('length');
    sliceArrives();

    const added = add('guide');
    expect(isOutdatedByASlice(added)).toBe(true);

    state.removeAnnotation('guide');
    expect(isOutdatedByASlice(added)).toBe(false);
  });

  it('has a guide whose observer sent an event before it was stored', () => {
    const guide = {
      annotationUID: 'guide',
      invalidated: false,
      metadata: {
        toolName: ReferenceCursors.toolName,
        FrameOfReferenceUID: 'body',
      },
      data: { handles: { points: [] } },
    };
    let isLocked;
    Object.defineProperty(guide, 'isLocked', {
      configurable: true,
      get: () => isLocked,
      set(value) {
        isLocked = value;
        sliceArrives();
      },
    });
    state.addAnnotation(guide);

    expect(isLocked).toBe(false);
    expect(isOutdatedByASlice(guide)).toBe(true);
  });

  it('has no record of a closed study', () => {
    const contour = addContour('contour');
    const closed = [addLength('length'), contour, addGuide('guide')];
    sliceArrives();
    closeStudy();
    // Outside a segment an outline is a measurement, which a slice would mark.
    delete contour.data.segmentation;
    closed.forEach((record) => (record.invalidated = false));
    const flags = () => closed.map(({ invalidated }) => invalidated);

    sliceArrives();
    expect(flags()).toEqual([false, false, false]);

    expect(isOutdatedByASlice(addLength('next'))).toBe(true);
    expect(flags()).toEqual([false, false, false]);
  });

  it('does not keep a closed study in memory', async () => {
    require('v8').setFlagsFromString('--expose_gc');
    const collect = require('vm').runInNewContext('gc');
    const open = () =>
      [addLength('length'), addContour('contour'), addGuide('guide')].map(
        (record) => new WeakRef(record)
      );
    const study = open();
    sliceArrives();
    closeStudy();
    const left = () => study.filter((record) => record.deref()).length;

    for (let n = 0; n < 20 && left(); n++) {
      // A weak reference is only released after the current task.
      await new Promise((resolve) => setTimeout(resolve, 0));
      collect();
    }
    expect(left()).toBe(0);
  });
});
