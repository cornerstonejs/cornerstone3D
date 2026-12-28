import { cache, eventTarget } from '@cornerstonejs/core';
import { Enums, segmentation } from '../src';
import { history as timeline, openBrushScene, SIZE } from './brushScene';
import { random } from './editTimelineRandom';
import {
  closeScene,
  history,
  imageOf,
  openScene,
  pane,
  segment,
  segmentationId,
  setMode,
  shown,
  voxels,
} from './labelmapScene';

// An edit is stored as a whole or not at all, and so are Accept, Undo and Redo.
// Here one write of a voxel fails somewhere in the middle, or the cache has no
// room for the layer that a segment needs.

const count = Number(process.env.SEEDS ?? 150);
const first = Number(process.env.FIRST_SEED ?? 1);
jest.setTimeout(Math.max(30000, count * 50));

const LENGTH = 32;
const KINDS = [
  ...['add', 'add', 'set', 'remove', 'group', 'propose', 'proposeGroup'],
  ...['accept', 'accept', 'reject', 'clear', 'copy', 'delete', 'create'],
  ...['move', 'lock', 'undo', 'undo', 'undo', 'redo', 'redo'],
];
const STORAGE = {
  'one layer': { layers: { A: undefined } },
  'two layers': {
    layers: { A: undefined, B: undefined },
    segments: { 1: ['A', 1], 2: ['B', 1], 3: ['A', 3] },
  },
  'a layer for one slice': {
    layers: { A: undefined, B: [1] },
    segments: { 1: ['A', 1], 2: ['B', 1], 3: ['A', 3] },
  },
};

function actionsOf(seed) {
  const next = random(seed);
  const int = (n) => Math.floor(next() * n);
  return Array.from({ length: 6 + (seed % 10) }, () => ({
    kind: KINDS[int(KINDS.length)],
    pick: int(60),
    start: int(LENGTH - 6),
    size: 1 + int(14),
    // The write that fails. Without a number all of them work.
    fails: int(3) ? 1 + int(9) : undefined,
  }));
}

const FAULT = 'this write fails';

async function play(actions, storage, mode) {
  openScene({
    segments: { 1: ['A', 1], 2: ['A', 2], 3: ['A', 3] },
    ...STORAGE[storage],
  });
  setMode(mode);
  const viewport = pane();
  const mask = () => segmentation.state.getSegmentation(segmentationId);
  const rows = () => Object.keys(mask().segments).map(Number);

  /** Counts down with every write to a mask image. */
  let writes;
  const watched = new WeakSet();
  function watch() {
    const { labelmaps } = mask().representationData.Labelmap;
    for (const { imageIds } of Object.values(labelmaps))
      for (const { voxelManager } of imageIds.map((id) => cache.getImage(id))) {
        if (watched.has(voxelManager)) continue;
        watched.add(voxelManager);
        const write = voxelManager.setAtIndex;
        voxelManager.setAtIndex = function (...args) {
          if (writes !== undefined && --writes === 0) throw new Error(FAULT);
          return write.apply(this, args);
        };
      }
  }

  const look = () =>
    JSON.stringify([
      voxels(),
      shown(),
      Object.entries(mask().segments).map(([index, row]) => [
        index,
        !!row.locked,
      ]),
      mask().segmentOrder,
      !!segmentation.getPreview(viewport),
    ]);
  const pick = (action, next = 0) =>
    rows()[(action.pick + next) % rows().length];
  const region = ({ start, size }) =>
    imageOf(
      Array.from(
        { length: Math.min(size, LENGTH - start) },
        (_, i) => start + i
      )
    );
  const change = (operation, options) => (action) =>
    segmentation.modifySegment(
      segment(pick(action)),
      operation,
      region(action),
      options
    );
  const group = (options) => (action) =>
    rows().length > 1 &&
    segmentation.modifySegments(
      [
        {
          target: segment(pick(action)),
          operation: 'add',
          input: region(action),
        },
        {
          target: segment(pick(action, 1)),
          operation: action.pick % 2 ? 'set' : 'add',
          input: region({ ...action, start: action.start + 4 }),
        },
      ],
      options
    );
  const pending = { viewport, preview: true };
  const run = {
    add: change('add'),
    set: change('set'),
    remove: change('remove'),
    group: group(),
    propose: change('add', pending),
    proposeGroup: group(pending),
    accept: () => segmentation.getPreview(viewport)?.accept(),
    reject: () => segmentation.getPreview(viewport)?.reject(),
    clear: (action) =>
      segmentation.helpers.clearSegmentValue(segmentationId, pick(action)),
    copy: (action) =>
      segmentation.copySegment({
        from: { segmentationId, segmentIndex: pick(action) },
        to: {
          segmentationId,
          ...(action.pick % 2 && { segmentIndex: pick(action, 1) }),
        },
      }),
    delete: (action) =>
      rows().length > 1 &&
      segmentation.removeSegment(segmentationId, pick(action)),
    create: () => segmentation.addSegment(segmentationId),
    move: (action) =>
      segmentation.helpers.moveSegmentToPrivateLabelmap(
        segmentationId,
        pick(action)
      ),
    lock(action) {
      const target = segment(pick(action));
      target[target.isLocked ? 'unlock' : 'lock']();
    },
    undo: () => history.undo(),
    redo: () => history.redo(),
  };
  try {
    for (const [n, action] of actions.entries()) {
      watch();
      const before = look();
      const { cursor } = history;
      const steps = history.entries.length;
      let error;
      writes = action.fails;
      try {
        await run[action.kind](action);
      } catch (thrown) {
        if (thrown.message !== FAULT) throw thrown;
        error = thrown;
      }
      writes = undefined;
      if (!error) continue;
      const label = `${n} ${action.kind}`;
      if (look() !== before) return `${label} left ${look()} of ${before}`;
      if (!['undo', 'redo'].includes(action.kind)) {
        if (history.entries.length !== steps || history.cursor !== cursor)
          return `${label} changed the history`;
        continue;
      }
      // Only the step that cannot run is gone.
      if (history.entries.length !== steps - 1) return `${label} kept its step`;
      history.clear();
    }
    // What is left replays in both directions.
    const states = [];
    for (let trip = 0; trip < 2; trip++)
      for (const direction of ['undo', 'redo'])
        do {
          states[history.cursor] ??= look();
          if (states[history.cursor] !== look())
            return `${direction} to ${history.cursor} gives ${look()}`;
        } while (history[direction]());
  } catch (error) {
    return error.stack;
  } finally {
    closeScene();
  }
}

it.each(
  Object.keys(STORAGE).flatMap((storage) =>
    ['all', 'none'].map((mode) => [storage, mode])
  )
)(
  `${count} random sequences on %s with overwriteMode %s never store a part`,
  async (storage, mode) => {
    for (let seed = first; seed < first + count; seed++) {
      let actions = actionsOf(seed);
      if (!(await play(actions, storage, mode))) continue;
      for (let n = actions.length - 1; n >= 0; n--) {
        const rest = actions.filter((_, i) => i !== n);
        if (await play(rest, storage, mode)) actions = rest;
      }
      const problem = await play(actions, storage, mode);
      expect({ seed, problem, actions }).toBeUndefined();
    }
  }
);

describe('a move to another layer that fails halfway', () => {
  /** From the given write on, every one fails until the result is called. */
  function breakWrites() {
    const { labelmaps } =
      segmentation.state.getSegmentation(segmentationId).representationData
        .Labelmap;
    const { voxelManager } = cache.getImage(labelmaps.A.imageIds[0]);
    const write = voxelManager.setAtIndex;
    let broken = true;
    voxelManager.setAtIndex = function (...args) {
      if (!broken) return write.apply(this, args);
      broken = false;
      throw new Error(FAULT);
    };
  }
  const images = () => [...cache._imageCache.keys()].sort();
  afterEach(closeScene);

  it('leaves no layer and no image behind', async () => {
    openScene({ segments: { 1: ['A', 1], 2: ['A', 2] } });
    const add = (index, own) =>
      segmentation.modifySegment(segment(index), 'add', imageOf(own));
    await add(1, [3, 4]);
    await add(2, [5]);
    const [before, cached] = [voxels(), images()];
    breakWrites();
    expect(() =>
      segmentation.helpers.moveSegmentToPrivateLabelmap(segmentationId, 1)
    ).toThrow(FAULT);
    expect(voxels()).toEqual(before);
    expect(images()).toEqual(cached);
  });

  it('for the sake of a proposal does not stop a new segment', async () => {
    openScene({ segments: { 1: ['A', 1] } });
    setMode('none');
    const viewport = pane();
    const options = { viewport, preview: true };
    await segmentation.modifySegment(segment(1), 'add', imageOf([3, 4]));
    await segmentation.modifySegment(
      segment(1),
      'add',
      imageOf([5, 6]),
      options
    );
    const heard = jest.fn();
    const { SEGMENTATION_MODIFIED } = Enums.Events;
    eventTarget.addEventListener(SEGMENTATION_MODIFIED, heard);
    try {
      breakWrites();
      expect(segmentation.addSegment(segmentationId)).toBe(2);
    } finally {
      eventTarget.removeEventListener(SEGMENTATION_MODIFIED, heard);
    }
    expect(heard).toHaveBeenCalled();
    expect(shown()).toEqual({ 1: [3, 4, 5, 6] });
    expect(segmentation.getPreview(viewport).accept()).toBe(true);
    expect(voxels()).toEqual({ 1: [3, 4, 5, 6] });
    expect(history.undo(3)).toBe(true);
    expect(voxels()).toEqual({ 1: [3, 4] });
  });
});

describe('a cache without room for another layer', () => {
  const ROOM = cache.getMaxCacheSize();
  const line = [
    [4, 4],
    [7, 4],
  ];
  const refused = jest.fn();
  let scene;
  beforeEach(async () => {
    scene = await openBrushScene();
    scene.setMode('none');
    scene.select(1);
    scene.stroke('paint', line);
    scene.select(2);
    timeline.clear();
    refused.mockClear();
    eventTarget.addEventListener(Enums.Events.CHANGE_REFUSED, refused);
    cache.setMaxCacheSize(1);
  });
  afterEach(() => {
    cache.setMaxCacheSize(ROOM);
    eventTarget.removeEventListener(Enums.Events.CHANGE_REFUSED, refused);
    scene.close();
  });
  const reasons = () =>
    refused.mock.calls.map(([event]) => event.detail.reason);
  const preview = () => segmentation.getPreview(scene.viewport);
  const over = (options) =>
    segmentation.modifySegment(
      scene.segment(2),
      'add',
      {
        grid: {
          dimensions: [SIZE, SIZE, 1],
          origin: [0, 0, 0],
          spacing: [1, 1, 1],
          direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        },
        runs: [4 * SIZE, 5 * SIZE],
      },
      options
    );

  it.each([
    ['a stroke', () => scene.stroke('paint', line)],
    ['an edit', async () => expect(await over()).toBe(false)],
    [
      'a proposal of an application',
      async () =>
        expect(await over({ viewport: scene.viewport, preview: true })).toBe(
          false
        ),
    ],
  ])('refuses %s that needs one, and says so', async (_name, edit) => {
    const before = scene.state();
    await edit();
    expect(reasons()).toEqual(['representation']);
    expect(scene.state()).toEqual(before);
    expect(timeline.canUndo).toBe(false);
  });

  it('keeps a stroke that waits, and its Accept until there is room', () => {
    const { stored } = scene.state();
    scene.stroke('previewPaint', line);
    // One step, as with a layer of its own.
    expect(timeline.cursor).toBe(1);
    const [[, marks]] = scene.state().pending;
    expect(marks.length).toBeGreaterThan(0);
    expect(preview().accept()).toBe(false);
    expect(reasons()).toEqual(['representation']);
    expect(scene.state().stored).toEqual(stored);
    expect(timeline.cursor).toBe(1);
    cache.setMaxCacheSize(ROOM);
    expect(preview().accept()).toBe(true);
    expect(scene.state().stored).toEqual({ ...stored, 2: marks });
    expect(timeline.undo(2)).toBe(true);
    expect(preview()).toBeUndefined();
    expect(scene.state().stored).toEqual(stored);
  });
});
