import { segmentation } from '../src';
import { history, openBrushScene, SIZE } from './brushScene';

let scene;
afterEach(() => scene.close());
const at = (x, y) => y * SIZE + x;
const line = [
  [7, 8],
  [9, 8],
];
/** Covers everything that a stroke along `line` can paint. */
const wide = [
  [5, 8],
  [7, 8],
  [9, 8],
];
/** The first stroke of a tool also covers its starting point. Later strokes
 * along the same line then have one footprint. */
function warmUp() {
  scene.select(1);
  scene.stroke('paint', line);
  history.undo();
  history.clear();
}

/** Copy a segment. The copy overlaps its source, so it gets its own layer. */
const copyOf = (index) =>
  segmentation.copySegment({
    from: { segmentationId: scene.key, segmentIndex: index },
    to: { segmentationId: scene.key },
  });

describe('segments on other layers', () => {
  // Only the left half passes the threshold.
  const half = (x) => (x < 8 ? 100 : 900);

  it.each(['threshold', 'paint'])(
    'a %s brush takes only the voxels that it paints',
    async (brush) => {
      scene = await openBrushScene({ value: half });
      scene.select(2);
      scene.stroke('paint', line);
      const copy = copyOf(2);
      segmentation.removeSegment(scene.key, 2);
      const before = scene.voxels();
      history.clear();
      scene.select(1);
      expect(scene.stroke(brush, wide)).toBe(true);
      const { 1: painted, [copy]: left = [] } = scene.voxels();
      expect(painted.length).toBeGreaterThan(0);
      if (brush === 'threshold')
        expect(painted.every((i) => i % SIZE < 8)).toBe(true);
      expect(left).toEqual(before[copy].filter((i) => !painted.includes(i)));
      expect(left.length > 0).toBe(brush === 'threshold');
      expect(history.undo()).toBe(true);
      expect(scene.voxels()).toEqual(before);
      expect(history.redo()).toBe(true);
      expect(scene.voxels()[1]).toEqual(painted);
      expect(scene.voxels()[copy] ?? []).toEqual(left);
    }
  );

  it('a stroke that a lock blocks completely changes no other segment', async () => {
    scene = await openBrushScene();
    scene.select(2);
    scene.stroke('paint', line);
    const copy = copyOf(2);
    scene.segment(2).lock();
    const before = scene.voxels();
    scene.select(1);
    scene.stroke('paint', line);
    expect(scene.voxels()).toEqual(before);
    expect(before[copy].length).toBeGreaterThan(0);
  });

  it('repainting the same voxels still takes them from an overlapping segment', async () => {
    scene = await openBrushScene();
    warmUp();
    scene.setMode('none');
    scene.select(2);
    scene.stroke('paint', line);
    scene.select(1);
    scene.stroke('paint', line);
    const both = scene.voxels();
    expect(both[1]).toEqual(both[2]);
    scene.setMode('all');
    scene.stroke('paint', line);
    expect(scene.voxels()).toEqual({ 1: both[1] });
    expect(history.undo()).toBe(true);
    expect(scene.voxels()).toEqual(both);
    expect(history.redo()).toBe(true);
    expect(scene.voxels()).toEqual({ 1: both[1] });
  });
});

it('with visible, a segment hidden in the same task keeps its voxels', async () => {
  scene = await openBrushScene();
  warmUp();
  scene.setMode('visible');
  scene.select(2);
  scene.stroke('paint', line);
  await scene.rendered();
  scene.select(1);
  const eye = scene.segment(2).display.forViewport(scene.viewport);
  const { 2: hidden } = scene.voxels();
  eye.setVisible(false);
  scene.stroke('paint', line);
  expect(scene.voxels()).toEqual({ 1: hidden, 2: hidden });
  eye.setVisible(true);
  scene.stroke('paint', line);
  expect(scene.voxels()).toEqual({ 1: hidden });
});

describe('a brush preview', () => {
  const accept = () => segmentation.getPreview(scene.viewport)?.accept();

  it.each(['all', 'none'])(
    'Accept stores the voxels that it shows after island removal (%s)',
    async (mode) => {
      // A small island under the pointer inside a ring of the same value.
      scene = await openBrushScene({
        value: (x, y) => {
          const r = Math.hypot(x - 8, y - 8);
          return r <= 1.6 || r > 2.9 ? 100 : 900;
        },
      });
      scene.setMode(mode);
      scene.select(2);
      scene.stroke('paint', line);
      const before = scene.voxels();
      scene.select(1);
      scene.stroke('previewIsland', [
        [8, 8],
        [8, 8.6],
      ]);
      const shown = scene.shown();
      expect(shown[1]).toContain(at(8, 8));
      expect(shown[1]).not.toContain(at(8, 11));
      expect(scene.voxels()).toEqual(before);
      expect(accept()).toBe(true);
      expect(scene.voxels()).toEqual({
        1: shown[1],
        2: mode === 'all' ? shown[2] : before[2],
      });
      expect(history.undo()).toBe(true);
      expect(scene.voxels()).toEqual(before);
      expect(scene.shown()).toEqual(shown);
    }
  );

  it('island removal gives a voxel back to an older pending stroke', async () => {
    scene = await openBrushScene({
      value: (x, y) => {
        const r = Math.hypot(x - 8, y - 8);
        return r <= 1.6 || r > 2.9 ? 100 : 900;
      },
    });
    const island = [
      [8, 8],
      [8, 8.6],
    ];
    scene.select(1);
    scene.stroke('previewIsland', island);
    const { 1: alone } = scene.shown();
    history.undo();
    scene.select(2);
    scene.stroke('previewPaint', line);
    const { 2: older } = scene.shown();
    scene.select(1);
    scene.stroke('previewIsland', island);
    const both = { 1: alone, 2: older.filter((i) => !alone.includes(i)) };
    expect(scene.shown()).toEqual(both);
    expect(accept()).toBe(true);
    expect(scene.voxels()).toEqual(both);
    expect(history.undo(2)).toBe(true);
    expect(scene.shown()).toEqual({ 2: older });
  });

  it('shows what it takes from a segment on another layer', async () => {
    scene = await openBrushScene();
    scene.select(2);
    scene.stroke('paint', line);
    copyOf(2);
    const before = scene.voxels();
    scene.select(1);
    scene.stroke('previewPaint', [
      [4, 8],
      [7, 8],
    ]);
    const shown = scene.shown();
    expect(scene.voxels()).toEqual(before);
    expect(scene.count(shown)[4]).toBeLessThan(before[4].length);
    expect(shown[4]).toEqual(before[4].filter((i) => !shown[1].includes(i)));
    expect(accept()).toBe(true);
    expect(scene.voxels()).toEqual(shown);
    expect(history.undo(2)).toBe(true);
    expect(scene.voxels()).toEqual(before);
    expect(scene.shown()).toEqual(before);
  });

  it('never shows paint on a segment that is locked on another layer', async () => {
    scene = await openBrushScene();
    scene.select(2);
    scene.stroke('paint', line);
    const copy = copyOf(2);
    segmentation.removeSegment(scene.key, 2);
    scene.segment(copy).lock();
    scene.select(1);
    const locked = scene.voxels()[copy];
    scene.stroke('previewPaint', [
      [3, 8],
      [7, 8],
    ]);
    const shown = scene.shown();
    expect(shown[copy]).toEqual(locked);
    expect(shown[1].some((i) => locked.includes(i))).toBe(false);
    expect(accept()).toBe(true);
    expect(scene.voxels()).toEqual(shown);
  });

  it.each([false, true])(
    'an eraser that waits leaves alone what is locked by now (own layer %s)',
    async (moved) => {
      scene = await openBrushScene();
      scene.select(1);
      scene.stroke('paint', line);
      scene.select(2);
      scene.stroke('paint', [
        [12, 8],
        [13, 8],
      ]);
      if (moved)
        segmentation.helpers.moveSegmentToPrivateLabelmap(scene.key, 1);
      const before = scene.voxels();
      scene.stroke('previewErase', [
        [8, 8],
        [13, 8],
      ]);
      const erased = scene.shown();
      expect(erased[1].length).toBeLessThan(before[1].length);
      scene.segment(1).lock();
      const spared = scene.shown();
      expect(spared).toEqual({
        1: before[1],
        ...(erased[2] && { 2: erased[2] }),
      });
      scene.segment(1).unlock();
      expect(scene.shown()).toEqual(erased);
      scene.segment(1).lock();
      expect(accept()).toBe(true);
      expect(scene.voxels()).toEqual(spared);
    }
  );

  it('with none, a pending stroke never covers the segment below it', async () => {
    scene = await openBrushScene();
    scene.setMode('none');
    scene.select(2);
    scene.stroke('paint', wide);
    const { 2: below } = scene.voxels();
    scene.select(1);
    scene.stroke('previewPaint', wide);
    const { 1: whole, 2: under } = scene.shown();
    expect(under).toEqual(below);
    scene.stroke('previewErase', line);
    const { 1: rest, 2: uncovered } = scene.shown();
    expect(uncovered).toEqual(below);
    expect(rest.length).toBeLessThan(whole.length);
    expect(accept()).toBe(true);
    expect(scene.voxels()).toEqual({ 1: rest, 2: below });
  });

  it('undo after Accept goes back through every stroke', async () => {
    scene = await openBrushScene();
    scene.select(1);
    const states = [scene.shown()];
    const step = (brush, points) => {
      scene.stroke(brush, points);
      states.push(scene.shown());
    };
    step('previewPaint', [
      [4, 8],
      [11, 8],
    ]);
    step('previewErase', [
      [7, 7],
      [8, 9],
    ]);
    scene.select(2);
    step('previewPaint', [
      [4, 6],
      [8, 6],
    ]);
    scene.select(1);
    step('previewPaint', [
      [5, 6],
      [6, 6],
    ]);
    const counts = states.map(scene.count);
    expect(new Set(counts.map((c) => JSON.stringify(c))).size).toBe(5);
    expect(accept()).toBe(true);
    expect(scene.voxels()).toEqual(states.at(-1));
    for (let round = 0; round < 2; round++) {
      for (let n = states.length - 1; n >= 0; n--) {
        expect(history.undo()).toBe(true);
        expect(scene.shown()).toEqual(states[n]);
        expect(scene.voxels()).toEqual({});
        if (!n) break;
      }
      expect(history.canUndo).toBe(false);
      for (const state of states.slice(1)) {
        expect(history.redo()).toBe(true);
        expect(scene.shown()).toEqual(state);
      }
      expect(history.redo()).toBe(true);
      expect(scene.voxels()).toEqual(states.at(-1));
    }
  });

  it('Accept after the strokes cancel out is a decision without a pixel change', async () => {
    const { eventTarget } = require('@cornerstonejs/core');
    const { Events } = require('../src/enums');
    scene = await openBrushScene();
    scene.select(1);
    scene.stroke('paint', [
      [4, 3],
      [5, 3],
    ]);
    const stored = scene.voxels();
    scene.stroke('previewPaint', [
      [8, 10],
      [9, 10],
    ]);
    const painted = scene.shown();
    scene.stroke('previewErase', [
      [7, 10],
      [8, 10],
      [10, 10],
    ]);
    expect(scene.shown()).toEqual(stored);
    const changed = jest.fn();
    eventTarget.addEventListener(Events.SEGMENTATION_DATA_MODIFIED, changed);
    try {
      expect(accept()).toBe(true);
      expect(segmentation.getPreview(scene.viewport)).toBeUndefined();
      expect(history.undo()).toBe(true);
      expect(segmentation.getPreview(scene.viewport)).toBeDefined();
      expect(scene.shown()).toEqual(stored);
      expect(history.undo()).toBe(true);
      expect(scene.shown()).toEqual(painted);
      expect(history.redo(2)).toBe(true);
      expect(segmentation.getPreview(scene.viewport)).toBeUndefined();
      expect(changed).not.toHaveBeenCalled();
      expect(scene.voxels()).toEqual(stored);
      // The older stroke is only reached after the whole preview.
      expect(history.undo(3)).toBe(true);
      expect(scene.voxels()).toEqual(stored);
      expect(history.undo()).toBe(true);
      expect(scene.voxels()).toEqual({});
    } finally {
      eventTarget.removeEventListener(
        Events.SEGMENTATION_DATA_MODIFIED,
        changed
      );
    }
  });
});
