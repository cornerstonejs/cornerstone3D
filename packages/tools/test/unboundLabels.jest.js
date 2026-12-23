import { cache, eventTarget } from '@cornerstonejs/core';
import { Enums, segmentation } from '../src';
import { draftPixels } from '../src/display/draftProjection';
import { volumeEdit } from '../src/utilities/segmentation/labelmapWrite';
import thresholdVolumeByRange from '../src/utilities/segmentation/thresholdVolumeByRange';
import { history as timeline, openBrushScene, SIZE } from './brushScene';
import { random } from './editTimelineRandom';
import {
  closeScene,
  history,
  imageOf,
  imagePixels,
  openScene,
  pane,
  segment,
  segmentationId,
  setMode,
  strokeOf,
} from './labelmapScene';

// A mask can have labels that belong to no segment: an application imported it
// with a part of the list, or writes values of its own. An eraser takes them
// with all else on the layer. With overwriteMode "none" it is for the selected
// segment alone, so they stay, however the mask is stored and shown.

const LOOSE = 9;
const at = (x, y) => y * SIZE + x;

describe('an eraser of an application, by the layer and the label', () => {
  afterEach(closeScene);
  const all = (length) => Array.from({ length }, (_, i) => i);
  const read = (layer, z = 0) =>
    Array.from({ length: 16 }, (_, i) => imagePixels(layer, z).getAtIndex(i));
  const row = (layer, ...labels) =>
    labels.forEach((label, i) => imagePixels(layer).setAtIndex(i, label));
  /** Every voxel of the target's grid, as the eraser of a tool marks them. */
  function erase(index, overwriteMode) {
    const edit = volumeEdit(
      { segmentationId, segmentIndex: index },
      { overwriteMode, viewport: pane() }
    );
    const marks = {
      visit: (_slice, { erase: clear }) => all(16).forEach(clear),
    };
    return edit.commit([{ marks, scope: 'everySegment' }]);
  }

  it.each([
    ['none', [0, 5, 1, 7, 0]],
    ['visible', [0, 0, 0, 0, 0]],
    ['all', [0, 0, 0, 0, 0]],
  ])(
    'follows the bindings and not the numbers, with overwriteMode %s',
    (mode, left) => {
      // Segment 5 is stored as 2. The labels 5 and 7 belong to nobody.
      openScene({ segments: { 1: ['A', 1], 5: ['A', 2] } });
      row('A', 2, 5, 1, 7, 2);
      const before = read('A');
      expect(erase(5, mode)).toBe(true);
      expect(read('A').slice(0, 5)).toEqual(left);
      expect(history.undo()).toBe(true);
      expect(read('A')).toEqual(before);
      expect(history.redo()).toBe(true);
      expect(read('A').slice(0, 5)).toEqual(left);
    }
  );

  it('works with labels above 255', () => {
    openScene({ wide: true, segments: { 1: ['A', 300], 2: ['A', 700] } });
    row('A', 300, 301, 700, 65535);
    expect(erase(1, 'none')).toBe(true);
    expect(read('A').slice(0, 4)).toEqual([0, 301, 700, 65535]);
    expect(erase(1, 'all')).toBe(true);
    expect(read('A')).toEqual(Array(16).fill(0));
  });

  it.each([
    ['none', [0, 7, 0], [8, 0, 8]],
    ['all', [0, 0, 0], [0, 0, 0]],
  ])(
    'looks at every image of a slice, with overwriteMode %s',
    (mode, first, second) => {
      openScene({
        layers: { A: undefined, B: undefined },
        segments: { 1: ['A', 1] },
      });
      const { labelmaps } =
        segmentation.state.getSegmentation(segmentationId).representationData
          .Labelmap;
      const { A, B } = labelmaps;
      A.imageIds = [...A.imageIds, ...B.imageIds];
      A.referencedImageIds = [...A.referencedImageIds, ...B.referencedImageIds];
      delete labelmaps.B;
      row('A', 1, 7, 0);
      row('B', 8, 1, 8);
      const before = [read('A'), read('B')];
      expect(erase(1, mode)).toBe(true);
      expect(read('A').slice(0, 3)).toEqual(first);
      expect(read('B').slice(0, 3)).toEqual(second);
      expect(history.undo()).toBe(true);
      expect([read('A'), read('B')]).toEqual(before);
    }
  );

  it('leaves other layers alone in none, and only their segments give way in all', () => {
    openScene({
      layers: { A: undefined, B: undefined },
      segments: { 1: ['A', 1], 2: ['B', 1] },
    });
    row('A', 1, 7);
    row('B', 1, 1, 7);
    expect(erase(1, 'none')).toBe(true);
    expect([read('A').slice(0, 3), read('B').slice(0, 3)]).toEqual([
      [0, 7, 0],
      [1, 1, 7],
    ]);
    expect(erase(1, 'all')).toBe(true);
    expect([read('A').slice(0, 3), read('B').slice(0, 3)]).toEqual([
      [0, 0, 0],
      [0, 0, 7],
    ]);
  });

  it('erases everything when a threshold run asks for that, in every mode', () => {
    openScene({ segments: { 1: ['A', 1], 2: ['A', 2] } });
    setMode('none');
    row('A', 1, 2, 7);
    const volume = volumeEdit({ segmentationId, segmentIndex: 1 }).volume;
    thresholdVolumeByRange(volume, [{ volume, lower: 1000, upper: 1001 }], {
      segmentationId,
      segmentIndex: 1,
      overwrite: true,
    });
    expect(read('A')).toEqual(Array(16).fill(0));
    expect(history.undo()).toBe(true);
    expect(read('A').slice(0, 3)).toEqual([1, 2, 7]);
  });

  it('is not what add, remove and set do', async () => {
    openScene({ segments: { 1: ['A', 1], 2: ['A', 2] } });
    const { modifySegment } = segmentation;
    const options = { overwriteMode: 'none' };
    row('A', 1, 7, 2);
    expect(
      await modifySegment(segment(1), 'remove', strokeOf(0, 8), options)
    ).toBe(true);
    expect(read('A').slice(0, 4)).toEqual([0, 7, 2, 0]);
    expect(await modifySegment(segment(1), 'set', imageOf([3]), options)).toBe(
      true
    );
    expect(read('A').slice(0, 4)).toEqual([0, 7, 2, 1]);
  });
});

describe('an eraser over a label without a segment', () => {
  let scene;
  /** Segments 1 and 2 side by side, and the loose label across both. */
  const loose = [6, 7, 8, 9].map((x) => at(x, 8));
  async function open({ mode, alone } = {}) {
    scene = await openBrushScene({ segments: { 1: {}, 2: {} } });
    for (const [index, x] of [
      [1, 6],
      [2, 10],
    ]) {
      scene.select(index);
      scene.stroke('paint', [
        [x, 5],
        [x + 0.2, 5],
      ]);
    }
    // Then no other segment is on the layer of the label.
    if (alone) segmentation.helpers.moveSegmentToPrivateLabelmap(scene.key, 2);
    for (const voxel of loose) scene.pixels().setAtIndex(voxel, LOOSE);
    scene.select(1);
    if (mode) scene.setMode(mode);
    timeline.clear();
  }
  afterEach(() => scene.close());

  /** The stored labels, wherever the segments are, and what the pane shows. */
  const look = () => ({
    stored: scene.voxels(),
    shown: scene.shown(),
    loose: loose.map((voxel) => scene.pixels().getAtIndex(voxel)),
  });
  const count = ({ stored }, index) => stored[index]?.length ?? 0;
  const without = (voxels, gone) => voxels.filter((i) => !gone.includes(i));
  function replays(before, after) {
    for (let round = 0; round < 2; round++) {
      expect(timeline.undo()).toBe(true);
      expect(look()).toEqual(before);
      expect(timeline.canUndo).toBe(false);
      expect(timeline.redo()).toBe(true);
      expect(look()).toEqual(after);
    }
  }

  const preview = () => segmentation.getPreview(scene.viewport);
  const across = [
    [5, 6],
    [11, 8],
  ];
  const erasers = {
    'a circle': () => scene.stroke('erase', across),
    'a sphere': () => scene.stroke('eraseSphere', across),
    ...Object.fromEntries(
      ['Circle', 'Rectangle', 'Sphere'].map((shape) => [
        shape + ' scissors',
        () => scene.cut(shape, across, 'ERASE_INSIDE'),
      ])
    ),
  };

  describe.each(Object.entries(erasers))('%s', (_name, erase) => {
    it.each(['all', 'visible'])(
      'takes it with overwriteMode %s, and Undo brings it back',
      async (mode) => {
        await open({ mode });
        const before = look();
        erase();
        const after = look();
        expect(after.loose).toContain(0);
        expect(count(after, 2)).toBeLessThan(count(before, 2));
        expect(count(after, 1)).toBeLessThan(count(before, 1));
        replays(before, after);
      }
    );

    it('leaves it alone with none, like every segment that is not selected', async () => {
      await open({ mode: 'none' });
      const before = look();
      erase();
      const after = look();
      expect(after.loose).toEqual(before.loose);
      expect(after.stored[2]).toEqual(before.stored[2]);
      expect(count(after, 1)).toBeLessThan(count(before, 1));
      replays(before, after);
    });
  });

  it.each([false, true])(
    'is no step with none when nothing else is under it (alone on the layer: %s)',
    async (alone) => {
      await open({ mode: 'none', alone });
      const before = look();
      const changed = jest.fn();
      const { SEGMENTATION_DATA_MODIFIED } = Enums.Events;
      eventTarget.addEventListener(SEGMENTATION_DATA_MODIFIED, changed);
      try {
        scene.stroke('erase', [
          [8, 11],
          [8.2, 11],
        ]);
        scene.stroke('previewErase', [
          [8, 11],
          [8.2, 11],
        ]);
      } finally {
        eventTarget.removeEventListener(SEGMENTATION_DATA_MODIFIED, changed);
      }
      expect(look()).toEqual(before);
      expect(changed).not.toHaveBeenCalled();
      expect(timeline.canUndo).toBe(false);
      expect(preview()).toBeUndefined();
    }
  );

  /** What a pane draws of the loose labels. */
  const drawn = () =>
    loose.map((voxel) => draftPixels(scene.pixels()).getAtIndex(voxel));

  it.each(
    ['all', 'visible', 'none'].flatMap((mode) => [
      [mode, false],
      [mode, true],
    ])
  )(
    'shows in the preview what Accept stores, with overwriteMode %s (alone on the layer: %s)',
    async (mode, alone) => {
      await open({ mode, alone });
      const before = look();
      scene.stroke('previewErase', across);
      const pending = look();
      const seen = drawn();
      expect(pending.stored).toEqual(before.stored);
      expect(pending.loose).toEqual(before.loose);
      if (mode === 'none') expect(seen).toEqual(before.loose);
      else expect(seen).toContain(0);
      expect(preview().accept()).toBe(true);
      const after = look();
      expect(after.stored).toEqual(pending.shown);
      expect(after.loose).toEqual(seen);
      expect(timeline.undo()).toBe(true);
      expect(look()).toEqual(pending);
      expect(drawn()).toEqual(seen);
      expect(timeline.undo()).toBe(true);
      expect(look()).toEqual(before);
      expect(timeline.redo(2)).toBe(true);
      expect(look()).toEqual(after);
    }
  );

  it.each([
    ['none', 'all'],
    ['all', 'none'],
  ])('keeps the mode %s of the stroke until Accept', async (mode, later) => {
    await open({ mode, alone: true });
    const before = look();
    scene.stroke('previewErase', across);
    const seen = drawn();
    scene.setMode(later);
    expect(drawn()).toEqual(seen);
    expect(preview().accept()).toBe(true);
    expect(look().loose).toEqual(seen);
    if (mode === 'none') expect(seen).toEqual(before.loose);
    else expect(seen).toContain(0);
  });

  it('still takes the visible ones when every other segment is hidden', async () => {
    await open({ mode: 'visible' });
    scene.segment(2).display.forViewport(scene.viewport).setVisible(false);
    const before = look();
    scene.stroke('erase', across);
    expect(look().loose).toContain(0);
    expect(look().stored[2]).toEqual(before.stored[2]);
  });

  it('respects a lock beside it', async () => {
    await open({ mode: 'all' });
    scene.segment(2).lock();
    timeline.clear();
    const before = look();
    scene.stroke('erase', across);
    const after = look();
    expect(after.stored[2]).toEqual(before.stored[2]);
    expect(after.loose).toContain(0);
    replays(before, after);
  });

  it.each(['the selected segment', 'the other one'])(
    'stays with none after %s got its own layer',
    async (which) => {
      await open({ mode: 'none' });
      const index = which === 'the other one' ? 2 : 1;
      segmentation.helpers.moveSegmentToPrivateLabelmap(scene.key, index);
      const { labelmaps, segmentBindings } = segmentation.state.getSegmentation(
        scene.key
      ).representationData.Labelmap;
      // An application can also write next to a segment on its own layer.
      const [imageId] = labelmaps[segmentBindings[index].labelmapId].imageIds;
      const own = cache.getImage(imageId).voxelManager;
      own.setAtIndex(at(8, 9), LOOSE);
      timeline.clear();
      const before = look();
      scene.stroke('erase', across);
      const after = look();
      expect(own.getAtIndex(at(8, 9))).toBe(LOOSE);
      expect(after.loose).toEqual(before.loose);
      expect(after.stored[2]).toEqual(before.stored[2]);
      expect(count(after, 1)).toBeLessThan(count(before, 1));
      replays(before, after);
    }
  );

  it('is the selected membership when its number is selected', async () => {
    await open({ mode: 'none' });
    const before = look();
    scene.select(LOOSE);
    expect(scene.stroke('erase', across)).toBe(true);
    const after = look();
    expect(after.loose).toEqual([0, 0, 0, 0]);
    expect(after.stored).toEqual(before.stored);
    expect(timeline.undo()).toBe(true);
    expect(look().loose).toEqual(before.loose);
    // The voxels of the application keep the row that the stroke made.
    expect(look().stored).toEqual({ ...before.stored, [LOOSE]: loose });
  });

  it('paint and Remove treat it as before', async () => {
    await open({ mode: 'none' });
    const before = look();
    const grid = {
      dimensions: [SIZE, SIZE, 1],
      origin: [0, 0, 0],
      spacing: [1, 1, 1],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    };
    const row = { grid, runs: [at(0, 8), at(SIZE, 8)] };
    const target = () => scene.segment(1);
    expect(await segmentation.modifySegment(target(), 'remove', row)).toBe(
      false
    );
    expect(look()).toEqual(before);
    scene.setMode('all');
    expect(await segmentation.modifySegment(target(), 'add', row)).toBe(true);
    expect(look().loose).toEqual([1, 1, 1, 1]);
    expect(timeline.undo()).toBe(true);
    expect(look()).toEqual(before);
  });

  /** Random strokes, cuts, moves and decisions. With none an eraser changes the
   * selected segment alone, whatever else the layers hold. */
  it('never loses one with none in 60 random sequences', async () => {
    for (let seed = 1; seed <= 60; seed++) {
      const next = random(seed);
      const int = (n) => Math.floor(next() * n);
      await open({ mode: 'none', alone: !(seed % 2) });
      const states = [look()];
      for (let n = 0; n < 6; n++) {
        const index = 1 + int(2);
        scene.select(index);
        const { stored } = look();
        const points = [0, 1].map(() => [4 + int(8), 4 + int(8)]);
        const { cursor } = timeline;
        const kind = int(5);
        if (kind === 0) scene.stroke('erase', points);
        else if (kind === 1) scene.cut('Rectangle', points, 'ERASE_INSIDE');
        else if (kind === 2) scene.stroke('previewErase', points);
        else if (kind === 3) preview()?.accept();
        else
          segmentation.helpers.moveSegmentToPrivateLabelmap(scene.key, index);
        const now = look();
        expect([seed, now.loose]).toEqual([seed, states[0].loose]);
        const other = 3 - index;
        // A decision is about both.
        if (kind !== 3)
          expect([seed, now.stored[other]]).toEqual([seed, stored[other]]);
        for (const own of [1, 2])
          expect(without(now.stored[own] ?? [], states[0].stored[own])).toEqual(
            []
          );
        if (timeline.cursor > cursor) states.push(now);
      }
      for (let n = states.length - 2; n >= 0; n--) {
        expect(timeline.undo()).toBe(true);
        expect([seed, n, look()]).toEqual([seed, n, states[n]]);
      }
      for (let n = 1; n < states.length; n++) {
        expect(timeline.redo()).toBe(true);
        expect([seed, n, look()]).toEqual([seed, n, states[n]]);
      }
      if (seed < 60) scene.close();
    }
  });
});
