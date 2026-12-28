import { cache, utilities } from '@cornerstonejs/core';
import { segmentation, setReadOnly } from '../src';
import { draftPixels } from '../src/display/draftProjection';
import { collections } from '../src/stateManagement/locking';
import {
  changed,
  closeScene,
  history,
  imageOf,
  lastRefusal,
  openScene,
  pane,
  segment,
  segmentationId,
  setMode,
  shown as shownByVoxel,
  voxels,
} from './labelmapScene';

// A proposal keeps what the user or a model wants. What a lock holds back
// follows from the locks of the moment: the panes show at any time what Accept
// would store, and a lock that goes away takes nothing with it.

const [LIVER, SPLEEN, TUMOR] = [1, 2, 3];
const storages = {
  'one layer': { layers: { A: undefined } },
  'two layers': {
    layers: { A: undefined, B: undefined },
    segments: { 1: ['A', 1], 2: ['B', 1], 3: ['A', 3] },
  },
};
const everyStorage = Object.keys(storages);
const target = { segmentationId, segmentIndex: LIVER };
const locks = {
  lock: (on) => segment(LIVER)[on ? 'lock' : 'unlock'](),
  protection: (on) => setReadOnly(target, on),
};

/** What the panes show. They draw whole slices, and tools read voxels. */
function shown(group = 1) {
  const byVoxel = shownByVoxel(group);
  const bySlice = voxels(group, (pixels) => {
    const values = draftPixels(pixels).getScalarData();
    return { getAtIndex: (i) => values[i] };
  });
  expect(bySlice).toEqual(byVoxel);
  return byVoxel;
}

let viewport;
function open(storage) {
  openScene({
    segments: { 1: ['A', 1], 2: ['A', 2], 3: ['A', 3] },
    ...storages[storage],
  });
  viewport = pane();
}
afterEach(closeScene);
const add = (index, own, options) =>
  segmentation.modifySegment(segment(index), 'add', imageOf(own), options);
const propose = (index, own) => add(index, own, { viewport, preview: true });
const preview = () => segmentation.getPreview(viewport);

describe.each(everyStorage)('a lock after a proposal, on %s', (storage) => {
  const before = { [LIVER]: [4, 5, 6] };
  const whole = { [LIVER]: [4], [TUMOR]: [5, 6, 7, 8] };
  const partly = { [LIVER]: [4, 5, 6], [TUMOR]: [7, 8] };
  beforeEach(async () => {
    open(storage);
    await add(LIVER, [4, 5, 6]);
    expect(await propose(TUMOR, [5, 6, 7, 8])).toBe(true);
    expect(shown()).toEqual(whole);
  });

  it.each(Object.keys(locks))(
    'shows what Accept stores, and nothing is lost (%s)',
    (kind) => {
      locks[kind](true);
      expect(shown()).toEqual(partly);
      expect(preview().accept()).toBe(true);
      expect(voxels()).toEqual(partly);
      // The step stored less than the proposal has. Undo gives all of it back.
      expect(history.undo()).toBe(true);
      expect(shown()).toEqual(partly);
      locks[kind](false);
      expect(voxels()).toEqual(before);
      expect(shown()).toEqual(whole);
      expect(preview().accept()).toBe(true);
      expect(voxels()).toEqual(whole);
      expect(history.undo()).toBe(true);
      expect(shown()).toEqual(whole);
    }
  );

  it('Redo stores what that Accept stored, also without the lock', () => {
    setReadOnly(target, true);
    expect(preview().accept()).toBe(true);
    expect(history.undo()).toBe(true);
    setReadOnly(target, false);
    expect(shown()).toEqual(whole);
    expect(history.redo()).toBe(true);
    expect(voxels()).toEqual(partly);
    expect(shown()).toEqual(partly);
  });

  it('is a step of its own for the user, and Undo shows the marks again', () => {
    segment(LIVER).lock();
    expect(shown()).toEqual(partly);
    expect(history.undo()).toBe(true);
    expect(shown()).toEqual(whole);
    expect(history.redo()).toBe(true);
    expect(shown()).toEqual(partly);
  });

  it('follows a write of the application on the locked segment', async () => {
    const { labelmaps, segmentBindings } =
      segmentation.state.getSegmentation(segmentationId).representationData
        .Labelmap;
    const { labelmapId, labelValue } = segmentBindings[LIVER];
    const [first] = labelmaps[labelmapId].imageIds;
    segment(LIVER).lock();
    cache.getImage(first).voxelManager.setAtIndex(8, labelValue);
    segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
      segmentationId
    );
    const now = { [LIVER]: [4, 5, 6, 8], [TUMOR]: [7] };
    expect(shown()).toEqual(now);
    expect(preview().accept()).toBe(true);
    expect(voxels()).toEqual(now);
  });

  it('on the proposed segment itself stops every decision to store', () => {
    segment(TUMOR).lock();
    expect(shown()).toEqual(whole);
    changed.mockClear();
    expect(preview().accept()).toBe(false);
    expect(lastRefusal()).toBe('locked');
    expect(changed).not.toHaveBeenCalled();
    expect(shown()).toEqual(whole);
    segment(TUMOR).unlock();
    expect(preview().accept()).toBe(true);
    expect(voxels()).toEqual(whole);
  });

  it.each(['mask', 'collection'])(
    'on the whole %s leaves the proposal as it is',
    (scope) => {
      const all =
        scope === 'mask'
          ? segmentation.get(segmentationId)
          : collections.get('default');
      all.lock();
      expect(shown()).toEqual(whole);
      expect(preview().accept()).toBe(false);
      all.unlock();
      expect(shown()).toEqual(whole);
      expect(preview().accept()).toBe(true);
      expect(voxels()).toEqual(whole);
    }
  );
});

describe.each(everyStorage)('a proposal under a lock, on %s', (storage) => {
  beforeEach(async () => {
    open(storage);
    await add(LIVER, [4, 5]);
  });

  it('stays open while nothing can be stored, and returns with the unlock', async () => {
    expect(await propose(TUMOR, [4, 5])).toBe(true);
    segment(LIVER).lock();
    const { cursor } = history;
    expect(shown()).toEqual({ [LIVER]: [4, 5] });
    expect(preview().accept()).toBe(false);
    expect(lastRefusal()).toBe('locked');
    expect(preview()).toBeDefined();
    expect(history.cursor).toBe(cursor);
    segment(LIVER).unlock();
    expect(shown()).toEqual({ [TUMOR]: [4, 5] });
    expect(preview().accept()).toBe(true);
    expect(voxels()).toEqual({ [TUMOR]: [4, 5] });
  });

  it('can be made under it, and shows the rest when the lock goes', async () => {
    segment(LIVER).lock();
    expect(await propose(TUMOR, [5, 6])).toBe(true);
    expect(shown()).toEqual({ [LIVER]: [4, 5], [TUMOR]: [6] });
    segment(LIVER).unlock();
    expect(shown()).toEqual({ [LIVER]: [4], [TUMOR]: [5, 6] });
    segment(LIVER).lock();
    expect(preview().accept()).toBe(true);
    expect(voxels()).toEqual({ [LIVER]: [4, 5], [TUMOR]: [6] });
  });

  it('is refused when it has no effect at all', async () => {
    segment(LIVER).lock();
    expect(await propose(TUMOR, [4, 5])).toBe(false);
    expect(lastRefusal()).toBe('locked');
    expect(preview()).toBeUndefined();
  });

  it('a press of Undo is not spent on marks that only a lock holds back', async () => {
    expect(await propose(TUMOR, [5, 6])).toBe(true);
    setReadOnly(target, true);
    expect(preview().accept()).toBe(true);
    // The application replaces all that this Accept stored.
    const { labelmaps, segmentBindings } =
      segmentation.state.getSegmentation(segmentationId).representationData
        .Labelmap;
    const { labelmapId } = segmentBindings[TUMOR];
    const [first] = labelmaps[labelmapId].imageIds;
    cache.getImage(first).voxelManager.setAtIndex(6, 0);
    setReadOnly(target, false);
    // Neither step of the proposal has anything left, so the first press
    // reaches the liver.
    expect(history.undo()).toBe(true);
    expect(preview()).toBeUndefined();
    expect(voxels()).toEqual({});
  });
});

it('an erase of one segment does not ask about its neighbors', async () => {
  open('two layers');
  setMode('none');
  await add(LIVER, [4, 5]);
  await add(TUMOR, [5, 6]);
  await add(SPLEEN, [5]);
  expect(voxels()).toEqual({
    [LIVER]: [4, 5],
    [SPLEEN]: [5],
    [TUMOR]: [5, 6],
  });
  await segmentation.modifySegment(segment(TUMOR), 'remove', imageOf([5]), {
    viewport,
    preview: true,
  });
  const erased = { [LIVER]: [4, 5], [SPLEEN]: [5], [TUMOR]: [6] };
  expect(shown()).toEqual(erased);
  segment(LIVER).lock();
  segment(SPLEEN).lock();
  expect(shown()).toEqual(erased);
  expect(preview().accept()).toBe(true);
  expect(voxels()).toEqual(erased);
});

it.each(['all', 'none'])(
  'follows an image of the locked segment that the application replaces (%s)',
  async (mode) => {
    open('two layers');
    setMode(mode);
    // The proposal is on another layer than the lock.
    await add(SPLEEN, [4, 5]);
    segment(SPLEEN).lock();
    expect(await propose(LIVER, [5, 6, 7])).toBe(true);
    expect(shown()).toEqual({ [SPLEEN]: [4, 5], [LIVER]: [6, 7] });
    const { labelmaps } =
      segmentation.state.getSegmentation(segmentationId).representationData
        .Labelmap;
    const image = cache.getImage(labelmaps.B.imageIds[0]);
    image.voxelManager = utilities.VoxelManager.createImageVoxelManager({
      width: 4,
      height: 4,
      scalarData: Uint8Array.from({ length: 16 }, (_, i) => Number(i === 7)),
      numberOfComponents: 1,
    });
    segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
      segmentationId
    );
    expect(preview()).toBeDefined();
    const now = { [SPLEEN]: [7], [LIVER]: [5, 6] };
    expect(shown()).toEqual(now);
    expect(preview().accept()).toBe(true);
    expect(voxels()).toEqual(now);
  }
);

it.each(everyStorage)(
  'two proposed segments look the same whether one is locked or not, on %s',
  async (storage) => {
    open(storage);
    await segmentation.modifySegments(
      [
        { target: segment(LIVER), operation: 'add', input: imageOf([4, 5]) },
        { target: segment(TUMOR), operation: 'add', input: imageOf([5, 6]) },
      ],
      { viewport, preview: true }
    );
    const both = { [LIVER]: [4], [TUMOR]: [5, 6] };
    expect(shown()).toEqual(both);
    segment(LIVER).lock();
    expect(shown()).toEqual(both);
    expect(preview().accept()).toBe(false);
    segment(LIVER).unlock();
    expect(preview().accept()).toBe(true);
    expect(voxels()).toEqual(both);
  }
);

it.each(['all', 'none'])(
  'each phase follows the locks, with overwriteMode %s',
  async (mode) => {
    openScene({
      groups: 2,
      segments: { 1: ['A', 1], 2: ['A', 2], 3: ['A', 3] },
    });
    setMode(mode);
    viewport = pane('two', 2);
    const phase = { dimensionGroupNumber: 2 };
    await add(LIVER, [4, 5], phase);
    await add(SPLEEN, [6], phase);
    expect(await propose(TUMOR, [5, 6, 7])).toBe(true);
    const free = shown(2);
    segment(LIVER).lock();
    expect(shown(2)).toEqual({
      ...free,
      [LIVER]: [4, 5],
      [TUMOR]: [6, 7],
    });
    const now = shown(2);
    expect(preview().accept()).toBe(true);
    expect(voxels(2)).toEqual(now);
    expect(voxels(1)).toEqual({});
  }
);
