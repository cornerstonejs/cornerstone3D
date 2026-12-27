import { cache, eventTarget, utilities } from '@cornerstonejs/core';
import { display, Enums, segmentation, setReadOnly, unload } from '../src';
import { releaseDisplay } from '../src/display';
import { openStroke } from '../src/display/draft';
import { setPointerHeld } from '../src/eventListeners/pointerState';
import { history, openBrushScene, SIZE } from './brushScene';

const { SEGMENTATION_DATA_MODIFIED, CHANGE_REFUSED, SEGMENTATION_MODIFIED } =
  Enums.Events;
const at = (x, y) => y * SIZE + x;
const line = [
  [6, 8],
  [10, 8],
];
const cell = [[8, 8]];
/** A small island under the pointer inside a ring of the same value. */
const target = (x, y) => {
  const r = Math.hypot(x - 8, y - 8);
  return r <= 1.6 || r > 2.9 ? 100 : 900;
};
/** A ring around the pointer with a hole of one voxel. */
const ring = (x, y) => (x === 8 && y === 7 ? 900 : 100);
/** Two areas that do not touch. The pointer stands in the left one. */
const halves = (x) => (x === 9 ? 900 : 100);

let scene;
const heard = {};
const listen = (type) => {
  heard[type] = jest.fn();
  eventTarget.addEventListener(type, heard[type]);
};
async function open(options) {
  scene = await openBrushScene(options);
  for (const type of [
    SEGMENTATION_DATA_MODIFIED,
    SEGMENTATION_MODIFIED,
    CHANGE_REFUSED,
  ])
    listen(type);
  return scene;
}
afterEach(() => {
  setPointerHeld('mouse', false);
  for (const [type, spy] of Object.entries(heard))
    eventTarget.removeEventListener(type, spy);
  scene.close();
});

const preview = () => segmentation.getPreview(scene.viewport);
const copyOf = (index) =>
  segmentation.copySegment({
    from: { segmentationId: scene.key, segmentIndex: index },
    to: { segmentationId: scene.key },
  });
/** Fill the image with a segment and give it a place in no history. */
function flood(index) {
  scene.select(index);
  scene.fill(8, 8);
  history.clear();
}
const without = (all, taken) => all.filter((i) => !taken.includes(i));
const reasons = () =>
  heard[CHANGE_REFUSED].mock.calls.map(([{ detail }]) => detail.reason);

/** Undo and Redo of the one step since `before`, twice. */
function replays(before) {
  const after = scene.state();
  for (let round = 0; round < 2; round++) {
    expect(history.undo()).toBe(true);
    expect(scene.state()).toEqual(before);
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toBe(true);
    expect(scene.state()).toEqual(after);
    expect(history.canRedo).toBe(false);
  }
}

describe('island removal (#25)', () => {
  it.each(['one layer', 'two layers'])(
    'gives the voxels of a removed island back to the segment below it (%s)',
    async (layers) => {
      await open({ value: target });
      flood(2);
      if (layers === 'two layers') {
        copyOf(2);
        segmentation.removeSegment(scene.key, 2);
        history.clear();
      }
      const before = scene.state();
      const [[index, below]] = Object.entries(before.stored);
      scene.select(1);
      scene.stroke('island', cell);
      const { 1: painted, [index]: left } = scene.voxels();
      expect(painted).toContain(at(8, 8));
      expect(painted).not.toContain(at(8, 11));
      // Nothing under the brush is without a segment afterwards.
      expect(left).toEqual(without(below, painted));
      expect(heard[SEGMENTATION_DATA_MODIFIED]).toHaveBeenCalled();
      replays(before);
    }
  );

  it('leaves nothing of either stroke after two undos', async () => {
    await open({ value: target });
    scene.select(1);
    scene.stroke('island', cell);
    scene.stroke('island', [
      [4, 12],
      [6, 12],
    ]);
    expect(history.undo(2)).toBe(true);
    expect(scene.voxels()).toEqual({});
    expect(history.canUndo).toBe(false);
  });

  it('keeps what the segment held before, connected or not', async () => {
    await open({ value: halves });
    scene.select(1);
    scene.stroke('paint', [[13, 8]]);
    const { 1: earlier } = scene.voxels();
    history.clear();
    const before = scene.state();
    scene.stroke('island', [[7, 8]]);
    const { 1: now } = scene.voxels();
    expect(now).toEqual(expect.arrayContaining(earlier));
    // The far side of the gap is an island of this stroke.
    expect(without(now, earlier).every((i) => i % SIZE < 9)).toBe(true);
    replays(before);
  });

  it.each([false, true])(
    'fills a hole, but not with voxels of another segment (own layer %s)',
    async (moved) => {
      await open({ value: ring });
      scene.select(1);
      scene.stroke('island', cell);
      expect(scene.voxels()[1]).toContain(at(8, 7));
      history.undo();
      const [image] = segmentation.state.getSegmentation(scene.key)
        .representationData.Labelmap.imageIds;
      cache.getImage(image).voxelManager.setAtIndex(at(8, 7), 2);
      if (moved)
        segmentation.helpers.moveSegmentToPrivateLabelmap(scene.key, 2);
      history.clear();
      const before = scene.state();
      scene.stroke('island', cell);
      expect(scene.voxels()[2]).toEqual([at(8, 7)]);
      expect(scene.voxels()[1]).not.toContain(at(8, 7));
      replays(before);
    }
  );

  it('over a pending segment takes only what is left after the cleanup', async () => {
    await open({ value: target });
    scene.select(2);
    scene.stroke('previewPaint', line);
    const { 2: pending } = scene.shown();
    scene.select(1);
    scene.stroke('island', cell);
    const { 1: painted } = scene.voxels();
    expect(scene.shown()).toEqual({
      1: painted,
      2: without(pending, painted),
    });
    expect(preview().accept()).toBe(true);
    expect(scene.voxels()).toEqual({
      1: painted,
      2: without(pending, painted),
    });
    expect(history.undo(2)).toBe(true);
    expect(scene.voxels()).toEqual({});
    expect(scene.shown()).toEqual({ 2: pending });
  });
});

describe('a click that the preview brush accepts itself (#33)', () => {
  it.each(['previewPaint', 'previewIsland', 'previewErase'])(
    '%s is one step, with the labels that it displaces on two layers',
    async (brush) => {
      await open({ value: target });
      flood(2);
      copyOf(2);
      history.clear();
      scene.select(brush === 'previewErase' ? 2 : 1);
      if (brush !== 'previewErase') scene.stroke('paint', [[3, 3]]);
      const older = scene.state();
      const { cursor } = history;
      scene.stroke(brush, cell);
      expect(history.cursor).toBe(cursor + 1);
      expect(preview()).toBeUndefined();
      const after = scene.state();
      expect(after.stored).not.toEqual(older.stored);
      expect(after.stored[4]).toEqual(after.stored[2]);
      expect(history.undo()).toBe(true);
      expect(scene.state()).toEqual(older);
      expect(preview()).toBeUndefined();
      expect(history.redo()).toBe(true);
      expect(scene.state()).toEqual(after);
    }
  );

  it('a press that trembles is still a click, on the first stroke and later', async () => {
    await open();
    scene.select(1);
    for (const x of [4, 11]) {
      const drag = scene.press('previewPaint', [x, 8]);
      drag.move([x + 0.2, 8]);
      drag.release();
      expect(preview()).toBeUndefined();
      expect(scene.voxels()[1]).toContain(at(x, 8));
    }
    expect(history.undo(2)).toBe(true);
    expect(scene.voxels()).toEqual({});
  });

  it('a press that trembles paints all of its way', async () => {
    await open();
    scene.select(1);
    const way = [
      [8, 8],
      [8.3, 8],
    ];
    const painted = [];
    for (const [point] of [[way[0]], [way[1]]]) {
      scene.stroke('paint', [point]);
      painted.push(scene.voxels()[1]);
      history.undo();
    }
    scene.stroke('paint', way);
    const { 1: all } = scene.voxels();
    expect(painted[0]).not.toEqual(painted[1]);
    for (const part of painted)
      expect(all).toEqual(expect.arrayContaining(part));
  });

  it('a short stroke that ends where the last one ended keeps its path', async () => {
    await open();
    scene.select(1);
    scene.stroke('paint', line);
    const { 1: painted } = scene.voxels();
    history.undo();
    scene.stroke('paint', line);
    expect(scene.voxels()[1]).toEqual(painted);
  });
});

describe('"use center" (#65)', () => {
  const border = [[9, 8]];
  /** Segment 1 loaded with its voxels left of x = 8. */
  function load() {
    const { imageIds } = segmentation.state.getSegmentation(scene.key)
      .representationData.Labelmap;
    for (const id of imageIds) {
      const { voxelManager } = cache.getImage(id);
      const pixels = voxelManager.getScalarData();
      for (let i = 0; i < pixels.length; i++) if (i % SIZE < 8) pixels[i] = 1;
    }
  }

  it.each([
    ['center', 1],
    ['center', 3],
    ['centerSphere', 3],
  ])(
    '%s pushes a loaded segment back after a stroke elsewhere (%i images)',
    async (brush, slices) => {
      await open({ slices });
      load();
      scene.select(2);
      scene.stroke('paint', [[13, 2]]);
      history.clear();
      scene.select(1);
      const before = scene.state();
      scene.stroke(brush, border);
      const { 1: left, 2: other } = scene.voxels();
      expect(left.length).toBeLessThan(8 * SIZE);
      expect(left.every((i) => i % SIZE < 8)).toBe(true);
      expect(other).toEqual(before.stored[2]);
      replays(before);
      history.undo();
      // On the segment itself the same brush extends it.
      scene.stroke(brush, [[7, 8]]);
      expect(scene.voxels()[1]).toContain(at(8, 8));
    }
  );

  it('looks only at the image under the pointer', async () => {
    await open({ slices: 3 });
    const { imageIds } = segmentation.state.getSegmentation(scene.key)
      .representationData.Labelmap;
    cache.getImage(imageIds[1]).voxelManager.getScalarData().fill(1);
    scene.select(1);
    scene.stroke('centerSphere', cell);
    expect(scene.voxels()[1]).toContain(at(8, 8));
  });

  it.each([false, true])(
    'paints nothing when it starts on another segment (own layer %s)',
    async (moved) => {
      await open();
      load();
      scene.select(2);
      scene.stroke('paint', [[11, 8]]);
      if (moved)
        segmentation.helpers.moveSegmentToPrivateLabelmap(scene.key, 2);
      const before = scene.voxels();
      scene.select(1);
      expect(before[2]).toContain(at(9, 8));
      scene.stroke('center', border);
      expect(scene.voxels()).toEqual(before);
    }
  );
});

describe('segments on other layers (#94)', () => {
  it.each(['paint', 'threshold', 'sphere', 'thresholdSphere', 'dynamic'])(
    'a lock on one of them stops %s for all of them',
    async (brush) => {
      await open();
      flood(2);
      const copy = copyOf(2);
      const other = copyOf(2);
      history.clear();
      scene.segment(copy).lock();
      history.clear();
      const before = scene.state();
      scene.select(1);
      scene.stroke(brush, line);
      expect(scene.state()).toEqual(before);
      expect(history.canUndo).toBe(false);
      scene.segment(copy).unlock();
      history.clear();
      scene.stroke(brush, line);
      const { 1: painted, [other]: left } = scene.voxels();
      expect(painted.length).toBeGreaterThan(0);
      expect(left).toEqual(without(before.stored[other], painted));
    }
  );

  it.each(['Circle', 'Rectangle', 'Sphere'])(
    '%s scissors fill and erase through all layers as one step',
    async (shape) => {
      await open({ slices: 3 });
      flood(2);
      const copy = copyOf(2);
      history.clear();
      const full = scene.state();
      scene.select(1);
      scene.cut(shape, [
        [8, 8],
        [11, 10],
      ]);
      const { 1: cut, 2: left, [copy]: rest } = scene.voxels();
      expect(cut.length).toBeGreaterThan(4);
      expect(rest).toEqual(left);
      expect(left).toEqual(without(full.stored[2].slice(0, 256), cut));
      replays(full);
      history.clear();
      const filled = scene.state();
      scene.cut(
        shape,
        [
          [8, 8],
          [11, 10],
        ],
        'ERASE_INSIDE'
      );
      expect(scene.voxels()).toEqual({ 2: left, [copy]: left });
      replays(filled);
      history.clear();
      const { stored } = scene.state();
      scene.cut(
        shape,
        [
          [3, 3],
          [5, 5],
        ],
        'ERASE_INSIDE'
      );
      expect(scene.voxels()[2].length).toBeLessThan(left.length);
      expect(scene.voxels()[copy]).toEqual(scene.voxels()[2]);
      expect(history.undo()).toBe(true);
      expect(scene.state().stored).toEqual(stored);
    }
  );

  it('with none, an eraser takes only the selected segment', async () => {
    await open();
    flood(2);
    scene.setMode('none');
    scene.select(1);
    scene.stroke('paint', line);
    const { 2: below } = scene.voxels();
    scene.stroke('erase', line);
    expect(scene.voxels()).toEqual({ 2: below });
  });

  it('with none, an eraser over a pending stroke keeps what lies below it', async () => {
    await open();
    scene.setMode('none');
    scene.select(2);
    scene.stroke('paint', line);
    const { 2: below } = scene.voxels();
    scene.select(1);
    scene.stroke('previewPaint', line);
    history.clear();
    scene.stroke('erase', line);
    expect(scene.voxels()).toEqual({ 2: below });
    expect(scene.shown()).toEqual({ 2: below });
    expect(history.undo()).toBe(true);
    expect(scene.shown()[1]).toEqual(below);
  });

  it('with none, an eraser hides no pending stroke of another segment', async () => {
    await open();
    scene.setMode('none');
    scene.select(2);
    scene.stroke('previewPaint', line);
    const shown = scene.shown();
    scene.select(1);
    const drag = scene.press('erase', line[0]);
    drag.move(line[1]);
    expect(scene.shown()).toEqual(shown);
    drag.release();
    expect(scene.shown()).toEqual(shown);
    expect(scene.voxels()).toEqual({});
  });

  it.each(['paint', 'erase', 'previewErase'])(
    'a lock during %s still protects the segment below it',
    async (brush) => {
      await open();
      flood(2);
      const copy = copyOf(2);
      history.clear();
      const before = scene.voxels();
      scene.select(1);
      const drag = scene.press(brush, line[0]);
      drag.move([8, 8]);
      scene.segment(copy).lock();
      history.clear();
      drag.move(line[1]);
      drag.release();
      preview()?.accept();
      expect(scene.voxels()).toEqual(before);
    }
  );

  it.each(['erase', 'previewErase'])(
    '%s shows nothing erased where a lock keeps the voxel',
    async (brush) => {
      await open();
      flood(2);
      const copy = copyOf(2);
      scene.segment(copy).lock();
      const before = scene.voxels();
      scene.select(1);
      const drag = scene.press(brush, line[0]);
      drag.move(line[1]);
      expect(scene.shown()).toEqual(before);
      drag.release();
      expect(scene.shown()).toEqual(before);
    }
  );

  it('a pending eraser still shows its losses after a segment moved', async () => {
    await open();
    flood(2);
    const copy = copyOf(2);
    scene.select(2);
    scene.stroke('previewErase', line);
    const shown = scene.shown();
    expect(shown[copy]).toEqual(shown[2]);
    expect(shown[2].length).toBeLessThan(SIZE * SIZE);
    segmentation.helpers.moveSegmentToPrivateLabelmap(scene.key, 2);
    expect(scene.shown()).toEqual(shown);
    expect(preview().accept()).toBe(true);
    expect(scene.voxels()).toEqual(shown);
  });

  it('a read-only segment that lost a voxel on another layer holds undo', async () => {
    await open();
    scene.select(2);
    scene.stroke('paint', line);
    const copy = copyOf(2);
    // Only the copy changes, because segment 2 holds these voxels already.
    scene.stroke('paint', line);
    expect(scene.voxels()[copy]).toBeUndefined();
    const readOnly = { segmentationId: scene.key, segmentIndex: copy };
    setReadOnly(readOnly, true);
    expect(history.undo()).toBe(false);
    setReadOnly(readOnly, false);
    expect(history.undo()).toBe(true);
    expect(scene.voxels()[copy]).toEqual(scene.voxels()[2]);
  });

  it('undo of a stroke that split a layer brings the layer back', async () => {
    await open();
    scene.setMode('none');
    scene.select(3);
    scene.stroke('paint', line);
    scene.segment(3).lock();
    scene.select(2);
    scene.stroke('paint', [[8, 11]]);
    scene.stroke('paint', [[3, 3]]);
    history.clear();
    const before = scene.state();
    const layers = scene.layerCount();
    scene.select(1);
    scene.stroke('paint', [
      [6, 11],
      [10, 11],
    ]);
    const after = scene.state();
    const { 1: painted, 3: locked } = scene.voxels();
    expect(scene.layerCount()).toBe(layers + 1);
    expect(after.stored[2]).toEqual(before.stored[2]);
    expect(painted.some((i) => locked.includes(i))).toBe(false);
    for (let round = 0; round < 2; round++) {
      expect(history.undo()).toBe(true);
      expect(scene.state()).toEqual(before);
      expect(scene.layerCount()).toBe(layers);
      expect(history.redo()).toBe(true);
      expect(scene.state()).toEqual(after);
    }
  });
});

describe('a stroke in progress', () => {
  it('is drawn over the stored voxels and stored once, on release', async () => {
    await open();
    scene.select(1);
    const drag = scene.press('paint', [4, 8]);
    drag.move([7, 8]);
    drag.move([11, 8]);
    const { 1: shown } = scene.shown();
    expect(shown.length).toBeGreaterThan(10);
    expect(scene.voxels()).toEqual({});
    expect(preview()).toBeUndefined();
    expect(history.canUndo).toBe(false);
    expect(heard[SEGMENTATION_DATA_MODIFIED]).not.toHaveBeenCalled();
    drag.release();
    expect(scene.voxels()).toEqual({ 1: shown });
    expect(scene.shown()).toEqual({ 1: shown });
    expect(heard[SEGMENTATION_DATA_MODIFIED]).toHaveBeenCalledTimes(1);
    expect(history.undo()).toBe(true);
    expect(history.canUndo).toBe(false);
  });

  it('shows what every layer loses', async () => {
    await open();
    flood(2);
    const copy = copyOf(2);
    scene.select(1);
    const drag = scene.press('paint', line[0]);
    drag.move(line[1]);
    const shown = scene.shown();
    expect(shown[copy]).toEqual(shown[2]);
    drag.release();
    expect(scene.voxels()).toEqual(shown);
  });

  it('keeps what the application writes under it', async () => {
    await open();
    scene.select(1);
    const [image] = segmentation.state.getSegmentation(scene.key)
      .representationData.Labelmap.imageIds;
    const pixels = cache.getImage(image).voxelManager;
    const drag = scene.press('paint', line[0]);
    drag.move(line[1]);
    pixels.setAtIndex(at(8, 8), 3);
    pixels.setAtIndex(at(2, 2), 3);
    segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
      scene.key
    );
    drag.release();
    const { 1: painted } = scene.voxels();
    expect(painted).toContain(at(8, 8));
    expect(scene.voxels()[3]).toEqual([at(2, 2)]);
    // The stroke replaced a value of the application, and Undo returns it.
    expect(history.undo()).toBe(true);
    expect(scene.voxels()).toEqual({ 3: [at(2, 2), at(8, 8)] });
    pixels.setAtIndex(at(7, 8), 2);
    expect(history.redo()).toBe(true);
    expect(scene.voxels()[1]).toEqual(without(painted, [at(7, 8)]));
    expect(scene.voxels()[2]).toEqual([at(7, 8)]);
  });

  it('stays on the segment where it started', async () => {
    await open();
    scene.select(1);
    const drag = scene.press('paint', line[0]);
    drag.move([8, 8]);
    scene.select(2);
    drag.move(line[1]);
    drag.release();
    expect(Object.keys(scene.voxels())).toEqual(['1']);
    expect(scene.voxels()[1]).toContain(at(10, 8));
  });

  it('two strokes over the same place store the second one only as far as it changes', async () => {
    await open();
    scene.select(1);
    scene.stroke('paint', line);
    heard[SEGMENTATION_DATA_MODIFIED].mockClear();
    const { cursor } = history;
    scene.stroke('paint', line);
    expect(history.cursor).toBe(cursor);
    expect(heard[SEGMENTATION_DATA_MODIFIED]).not.toHaveBeenCalled();
  });

  it('is stored by the next press when its release got lost', async () => {
    await open();
    scene.select(1);
    const lost = scene.press('paint', [4, 4]);
    lost.move([8, 4]);
    const { 1: shown } = scene.shown();
    const drag = scene.press('paint', [4, 11]);
    expect(scene.voxels()).toEqual({ 1: shown });
    drag.move([8, 11]);
    drag.release();
    expect(scene.voxels()[1].length).toBeGreaterThan(shown.length);
    expect(history.undo()).toBe(true);
    expect(scene.voxels()).toEqual({ 1: shown });
    expect(history.undo()).toBe(true);
    expect(scene.voxels()).toEqual({});
  });

  const interruptions = {
    'a second finger': (drag) => drag.move([9, 8], 2),
    'a lock on its segment': () => scene.segment(1).lock(),
    'a read-only segmentation': () =>
      setReadOnly({ segmentationId: scene.key }, true),
    'deletion of its segment': () => segmentation.removeSegment(scene.key, 1),
    'unloading the segmentation': () => unload({ segmentationId: scene.key }),
    'a closed pane': () => releaseDisplay(scene.viewport),
    'cancel with a pressed button': () => {
      setPointerHeld('mouse', true);
      const { context } = require('../src');
      expect(context.forViewport(scene.viewport).cancel()).toBe(false);
      expect(context.forViewport(scene.viewport).cancel({ all: true })).toBe(
        true
      );
      setPointerHeld('mouse', false);
    },
    'cancel of its collection': () =>
      expect(display.cancel({ collectionId: 'default' })).toBe(true),
    'cancel of the tool': () =>
      expect(scene.toolOf('paint').cancel()).toBe(scene.key),
  };
  it.each(Object.keys(interruptions))(
    'leaves no trace after %s',
    async (name) => {
      await open();
      scene.select(3);
      scene.stroke('paint', [[8, 11]]);
      const { 3: other } = scene.voxels();
      history.clear();
      heard[SEGMENTATION_DATA_MODIFIED].mockClear();
      const pixels = scene.pixels();
      scene.select(1);
      const drag = scene.press('paint', line[0]);
      drag.move(line[1]);
      interruptions[name](drag);
      expect(openStroke(scene.viewport)).toBeUndefined();
      const stored = pixels.getScalarData().slice();
      drag.move([12, 12]);
      drag.release();
      expect(pixels.getScalarData()).toEqual(stored);
      expect(stored.filter(Boolean).length).toBe(other.length);
      expect(utilities.VoxelManager.forRender(pixels)).toBe(pixels);
    }
  );

  it('does not return with its segment', async () => {
    await open();
    scene.select(1);
    scene.stroke('paint', [[3, 3]]);
    const before = scene.voxels();
    const drag = scene.press('paint', line[0]);
    drag.move(line[1]);
    segmentation.removeSegment(scene.key, 1);
    drag.release();
    expect(history.undo()).toBe(true);
    expect(scene.voxels()).toEqual(before);
    expect(scene.shown()).toEqual(before);
    expect(openStroke(scene.viewport)).toBeUndefined();
  });

  it('ends when the application replaces the voxels under it', async () => {
    await open();
    scene.select(1);
    const drag = scene.press('paint', line[0]);
    drag.move([8, 8]);
    const [id] = segmentation.state.getSegmentation(scene.key)
      .representationData.Labelmap.imageIds;
    cache.getImage(id).voxelManager =
      utilities.VoxelManager.createImageVoxelManager({
        width: SIZE,
        height: SIZE,
        numberOfComponents: 1,
        scalarData: new Uint8Array(SIZE * SIZE),
      });
    drag.move(line[1]);
    drag.release();
    expect(scene.voxels()).toEqual({});
    expect(history.canUndo).toBe(false);
    expect(reasons()).toEqual(['changedWhileRunning']);
    scene.stroke('paint', line);
    expect(scene.voxels()[1].length).toBeGreaterThan(0);
  });

  it('is dropped when the strategy fails, and the next stroke works', async () => {
    await open();
    scene.select(1);
    const drag = scene.press('paint', line[0]);
    drag.move([8, 8]);
    const { configuration } = scene.toolOf('paint');
    const { FILL_INSIDE_CIRCLE: fill } = configuration.strategies;
    const failing = Object.assign(() => {}, fill, {
      onInteractionEnd() {
        throw new Error('No cleanup');
      },
    });
    configuration.strategies = {
      ...configuration.strategies,
      FILL_INSIDE_CIRCLE: failing,
    };
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const errors = [];
    const onError = (event) => {
      errors.push(event.error?.message);
      event.preventDefault();
    };
    window.addEventListener('error', onError);
    drag.release();
    window.removeEventListener('error', onError);
    log.mockRestore();
    expect(errors).toEqual(['No cleanup']);
    expect(scene.voxels()).toEqual({});
    expect(openStroke(scene.viewport)).toBeUndefined();
    configuration.strategies = {
      ...configuration.strategies,
      FILL_INSIDE_CIRCLE: fill,
    };
    scene.stroke('paint', line);
    expect(scene.voxels()[1].length).toBeGreaterThan(0);
  });
});

describe('the first stroke of a number without a segment', () => {
  const NEW = 7;
  const rows = () => scene.state().rows;

  it.each(['paint', 'previewPaint', 'island', 'fill', 'cut'])(
    '%s creates the segment, and undo takes it back',
    async (kind) => {
      await open();
      scene.select(NEW);
      const before = scene.state();
      if (kind === 'fill') scene.fill(8, 8);
      else if (kind === 'cut') scene.cut('Circle', line);
      else scene.stroke(kind, kind === 'paint' ? line : cell);
      expect(rows()).toEqual([1, 2, 3, NEW]);
      expect(heard[SEGMENTATION_MODIFIED]).toHaveBeenCalled();
      const uid = segmentation.state.getSegmentation(scene.key).segments[NEW]
        .segmentUID;
      replays(before);
      expect(
        segmentation.state.getSegmentation(scene.key).segments[NEW].segmentUID
      ).toBe(uid);
      // The number is still selected, so it can be painted again.
      history.undo();
      scene.stroke('paint', line);
      expect(scene.voxels()[NEW].length).toBeGreaterThan(0);
    }
  );

  it('creates nothing when no voxel changes', async () => {
    await open({ value: () => 900 });
    scene.select(NEW);
    heard[SEGMENTATION_MODIFIED].mockClear();
    const before = scene.state();
    expect(scene.stroke('threshold', line)).toBe(true);
    expect(scene.state()).toEqual(before);
    expect(history.canUndo).toBe(false);
    expect(heard[SEGMENTATION_MODIFIED]).not.toHaveBeenCalled();
  });

  it('lets the older segment of that number come back', async () => {
    await open();
    scene.select(3);
    scene.stroke('paint', line);
    history.clear();
    const before = scene.state();
    expect(segmentation.removeSegment(scene.key, 3)).toBe(true);
    scene.select(3);
    scene.stroke('paint', [[4, 3]]);
    const painted = scene.state();
    expect(history.undo(2)).toBe(true);
    expect(scene.state()).toEqual(before);
    expect(history.redo(2)).toBe(true);
    expect(scene.state()).toEqual(painted);
  });

  it('redo works after another segment was selected', async () => {
    await open();
    scene.select(NEW);
    scene.stroke('paint', line);
    const painted = scene.state();
    history.undo();
    scene.select(1);
    expect(rows()).toEqual([1, 2, 3]);
    expect(history.redo()).toBe(true);
    expect(scene.state()).toEqual(painted);
  });

  it('stays while the application uses it, and redo still works', async () => {
    await open();
    scene.select(NEW);
    scene.stroke('paint', line);
    const { labelValue } = segmentation.state.getSegmentation(scene.key)
      .representationData.Labelmap.segmentBindings[NEW];
    scene.pixels().setAtIndex(at(2, 2), labelValue);
    const { [NEW]: both } = scene.voxels();
    expect(history.undo()).toBe(true);
    expect(rows()).toContain(NEW);
    expect(scene.voxels()).toEqual({ [NEW]: [at(2, 2)] });
    expect(history.redo()).toBe(true);
    expect(scene.voxels()).toEqual({ [NEW]: both });
  });

  it('ends redo when the number went to a segment of the application', async () => {
    await open();
    scene.select(NEW);
    scene.stroke('paint', line);
    history.undo();
    scene.select(1);
    segmentation.addSegment(scene.key, { segmentIndex: NEW });
    expect(history.redo()).toBe(false);
    expect(scene.voxels()).toEqual({});
  });

  it.each([true, false])(
    'undo of Accept shows the proposal again (still selected %s)',
    async (selected) => {
      await open();
      scene.select(NEW);
      scene.stroke('previewPaint', line);
      const { pending } = scene.state();
      const [[, marks]] = pending;
      expect(rows()).toEqual([1, 2, 3]);
      expect(preview().accept()).toBe(true);
      expect(scene.voxels()).toEqual({ [NEW]: marks });
      expect(rows()).toEqual([1, 2, 3, NEW]);
      if (!selected) scene.select(1);
      expect(history.undo()).toBe(true);
      expect(preview()).toBeDefined();
      // The proposal keeps the number, so it needs no row.
      expect(rows()).toEqual([1, 2, 3]);
      expect(scene.state().pending).toEqual(pending);
      expect(scene.voxels()).toEqual({});
      expect(history.redo()).toBe(true);
      expect(scene.voxels()).toEqual({ [NEW]: marks });
      expect(rows()).toEqual([1, 2, 3, NEW]);
    }
  );
});

it('batches a sphere stroke by rows and keeps the live draft, bounds and history correct', async () => {
  await open({ slices: 7 });
  scene.select(1);
  const before = scene.state();
  const drag = scene.press('sphere', [3, 8]);
  drag.move([5, 8]);
  const { view } = openStroke(scene.viewport);
  const markedVoxels = () =>
    Array.from({ length: view.getScalarDataLength() }, (_, i) => i)
      .filter((i) => view.getAtIndex(i))
      .map((i) => view.toIJK(i));
  const first = markedVoxels();
  const write = jest.spyOn(view, 'setAtIndex');
  drag.move([12, 8]);
  const calls = write.mock.calls.length;
  write.mockRestore();
  const marked = markedVoxels();
  const bounds = [0, 1, 2].map((axis) => {
    const coords = marked.map((point) => point[axis]);
    return [Math.min(...coords), Math.max(...coords)];
  });
  const slices = new Set(marked.map((point) => point[2]));
  const { shown, stored } = scene.state();
  drag.release();
  expect(slices.size).toBeGreaterThan(1);
  expect(first.length).toBeLessThan(marked.length);
  expect(view.getBoundsIJK()).toEqual(bounds);
  expect(view.modifiedSlices).toEqual(slices);
  expect(stored).toEqual(before.stored);
  expect(scene.state().stored).toEqual(shown);
  replays(before);
  // A slow path for an individual mark must not be called once per voxel.
  expect(calls).toBeLessThanOrEqual(view.dimensions[1] * slices.size);
});
