import { cache } from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  BrushTool,
  context,
  LabelMapEditWithContourTool as Trace,
  segmentation,
  setReadOnly,
} from '../src';
import { SIZE } from './brushScene';
import {
  corners,
  dense,
  eventsOf,
  Freehand,
  history,
  openContourScene,
  settled,
} from './contourScene';

// BrushTool.viewportContoursToLabelmap turns outlines into voxels. It is one
// edit with the locks and the overwrite policy of every other edit, and it
// uses up its outlines in the same step.
const ROI = 'PlanarFreehandROI';
let scene;
afterEach(() => scene.close());

/** Segments 1 and 2 cover the same disk, each on a layer of its own. */
async function open() {
  scene = await openContourScene({ slices: 5 });
  context
    .forViewport(scene.viewport)
    .configure({ activeSegmentationId: scene.maskKey });
  scene.setMode('none');
  for (const index of [2, 1]) {
    segmentation.segmentIndex.setActiveSegmentIndex(scene.maskKey, index);
    scene.stroke('paint', [
      [8, 8],
      [8.2, 8],
    ]);
  }
  expect(scene.layerCount()).toBe(2);
  scene.setMode('all');
  history.clear();
  return scene;
}
/** A measurement, so it has no segment. */
function measure(from, to) {
  const points = dense(corners(from, to)).map(([x, y]) => [x, y, 0]);
  const record = {
    annotationUID: 'outline',
    metadata: { toolName: ROI, ...scene.viewport.getViewReference() },
    data: {
      handles: { points: [] },
      cachedStats: {},
      contour: { closed: true, polyline: points },
    },
  };
  annotation.state.addAnnotation(record, { viewport: scene.viewport });
  return record;
}
const fill = (options) =>
  BrushTool.viewportContoursToLabelmap(scene.viewport, options);
const mask = (index) => segmentation.get(scene.maskKey).segment(index);
/** The number of voxels of a segment inside the small square. */
const within = (index) =>
  (scene.voxels()[index] ?? []).filter((i) => {
    const [x, y] = [i % SIZE, Math.floor(i / SIZE)];
    return x >= 7 && x <= 9 && y >= 7 && y <= 9;
  }).length;
const all = () => ({
  voxels: scene.voxels(),
  outlines: annotation.state.getAllAnnotations().map((a) => a.annotationUID),
});

describe('an outline inside a segment clears the area', () => {
  it.each([
    ['all', {}, [0, 0]],
    ['all', { hide: true }, [0, 0]],
    ['none', {}, [0, 9]],
    ['visible', {}, [0, 0]],
    ['visible', { hide: true }, [0, 9]],
    // A lock keeps the voxel of the other segments too, as for a brush.
    ['all', { lock: true }, [9, 9]],
  ])('with overwriteMode %s and %o', async (mode, { hide, lock }, left) => {
    await open();
    scene.setMode(mode);
    if (hide) mask(2).display.forViewport(scene.viewport).setVisible(false);
    if (lock) mask(2).lock();
    history.clear();
    measure(7, 9);
    const before = all();
    expect([within(1), within(2)]).toEqual([9, 9]);
    const changed = left.join() !== '9,9';
    expect(fill()).toBe(changed);
    expect([within(1), within(2)]).toEqual(left);
    expect(history.canUndo).toBe(changed);
    if (!changed) return expect(all()).toEqual(before);
    const after = all();
    expect(after.outlines).toEqual([]);
    for (let round = 0; round < 2; round++) {
      expect(history.undo()).toBe(true);
      expect(all()).toEqual(before);
      expect(history.canUndo).toBe(false);
      expect(history.redo()).toBe(true);
      expect(all()).toEqual(after);
      expect(history.canRedo).toBe(false);
    }
  });
});

it('paints an empty area with the selected segment, and keeps an outline on request', async () => {
  await open();
  measure(12, 14);
  expect(fill({ removeContours: false })).toBe(true);
  expect(annotation.state.getAnnotation('outline')).toBeDefined();
  expect(scene.voxels()[1]).toContain(13 * SIZE + 13);
  expect(scene.voxels()[2]).not.toContain(13 * SIZE + 13);
  expect(history.undo()).toBe(true);
  expect(scene.voxels()[1]).not.toContain(13 * SIZE + 13);
  expect(history.canUndo).toBe(false);
});

it('tells about the mask when the outline is gone too, also in Undo and Redo', async () => {
  await open();
  measure(7, 9);
  for (const move of [fill, () => history.undo(), () => history.redo()]) {
    const seen = await eventsOf(move, all);
    const now = all();
    expect(seen.map(({ name }) => name).sort()).toEqual([
      expect.stringMatching(/^ANNOTATION_(ADDED|REMOVED)$/),
      'SEGMENTATION_DATA_MODIFIED',
    ]);
    for (const { state } of seen) expect(state).toEqual(now);
  }
});

it('changes nothing when an outline is protected', async () => {
  await open();
  measure(7, 9);
  setReadOnly({ annotationUID: 'outline' }, true);
  const before = all();
  expect(fill()).toBe(false);
  expect(all()).toEqual(before);
  expect(history.canUndo).toBe(false);
  // The outline is used up in the step, so signing it off later holds it.
  setReadOnly({ annotationUID: 'outline' }, false);
  expect(fill()).toBe(true);
  setReadOnly({ segmentationId: scene.maskKey }, true);
  expect(history.undo()).toBe(false);
  setReadOnly({ segmentationId: scene.maskKey }, false);
  expect(history.undo()).toBe(true);
  expect(all()).toEqual(before);
});

it('takes the contours between its outline and the next one into the step', async () => {
  await open();
  const { viewport } = scene;
  context.forViewport(viewport).configure({ activeSegmentationId: scene.key });
  await scene.go(0);
  scene.ring([8, 8], 1.5);
  await settled();
  await scene.go(4);
  scene.ring([8, 8], 5);
  await settled();
  expect(scene.summary()).toBe('0 1* 2* 3* 4');
  await scene.go(0);
  context
    .forViewport(viewport)
    .configure({ activeSegmentationId: scene.maskKey });
  history.clear();
  const contours = scene.state();
  const voxels = scene.voxels();
  expect(
    fill({
      annotationFilter: (items) =>
        items.filter((a) => a.metadata.toolName === Freehand.toolName),
    })
  ).toBe(true);
  expect(scene.summary()).toBe('4');
  expect(scene.voxels()).not.toEqual(voxels);
  expect(history.undo()).toBe(true);
  expect(history.canUndo).toBe(false);
  expect(scene.state()).toEqual(contours);
  expect(scene.voxels()).toEqual(voxels);
  expect(history.redo()).toBe(true);
  expect(scene.summary()).toBe('4');
});

it('stores a trace of the tool as voxels only', async () => {
  await open();
  addTool(Trace);
  scene.group.setToolDisabled('paint');
  scene.group.setToolPassive(Freehand.toolName);
  scene.group.addTool(Trace.toolName);
  scene.group.setToolActive(Trace.toolName, { bindings: [{ mouseButton: 1 }] });
  const before = all();
  scene.draw(dense(corners(7, 9), 3));
  expect(before.outlines).toEqual([]);
  expect(all().outlines).toEqual([]);
  expect([within(1), within(2)]).toEqual([0, 0]);
  expect(history.undo()).toBe(true);
  expect(all()).toEqual(before);
  expect(history.canUndo).toBe(false);
});

describe('a trace that starts beside the segments', () => {
  /** Segment 1 on the left and segment 2 on the right, in one labelmap. */
  async function openSideBySide() {
    scene = await openContourScene({ slices: 5 });
    context
      .forViewport(scene.viewport)
      .configure({ activeSegmentationId: scene.maskKey });
    for (const [index, x] of [
      [2, 11],
      [1, 4],
    ]) {
      segmentation.segmentIndex.setActiveSegmentIndex(scene.maskKey, index);
      scene.stroke('paint', [
        [x, 8],
        [x + 0.2, 8],
      ]);
    }
    expect(scene.layerCount()).toBe(1);
    addTool(Trace);
    scene.group.setToolDisabled('paint');
    scene.group.setToolPassive(Freehand.toolName);
    scene.group.addTool(Trace.toolName);
    scene.group.setToolActive(Trace.toolName, {
      bindings: [{ mouseButton: 1 }],
    });
    history.clear();
  }
  const box = [
    [0, 7],
    [15, 7],
    [15, 9],
    [0, 9],
  ];
  /** The points of a trace, and the first and last row that it covers. */
  const traces = {
    box: [dense(box, 15), [7, 9]],
    line: [Array.from({ length: 16 }, (_, x) => [x, 8]), [8, 8]],
  };
  /** What stays of the voxels of a segment beside these rows. */
  const beside = (voxels, [from, to]) =>
    voxels.filter((i) => {
      const y = Math.floor(i / SIZE);
      return y < from || y > to;
    });

  // The background extends over all that the trace crosses, as in 5.x.
  it.each([
    ['box', 'all', {}, [1, 2]],
    ['line', 'all', {}, [1, 2]],
    ['box', 'visible', {}, [1, 2]],
    ['box', 'visible', { hide: true }, [1]],
    ['box', 'none', {}, [1]],
    ['box', 'all', { lock: true }, [1]],
  ])(
    'a %s with overwriteMode %s and %o clears segments %j',
    async (shape, mode, { hide, lock }, cleared) => {
      await openSideBySide();
      scene.setMode(mode);
      if (hide) mask(2).display.forViewport(scene.viewport).setVisible(false);
      if (lock) mask(2).lock();
      history.clear();
      const before = all();
      const [trace, rows] = traces[shape];
      scene.draw(trace);
      const after = all();

      expect(after.outlines).toEqual([]);
      for (const index of [1, 2]) {
        const kept = beside(before.voxels[index], rows);
        expect(kept.length).toBeLessThan(before.voxels[index].length);
        expect(after.voxels[index]).toEqual(
          cleared.includes(index) ? kept : before.voxels[index]
        );
      }
      expect(history.undo()).toBe(true);
      expect(all()).toEqual(before);
      expect(history.canUndo).toBe(false);
      expect(history.redo()).toBe(true);
      expect(all()).toEqual(after);
    }
  );

  // A mask that is added without a list of segments has such labels. With none
  // the trace is for the selected segment alone.
  it.each([
    ['all', [9, 0, 0, 0, 9]],
    ['visible', [9, 0, 0, 0, 9]],
    ['none', [9, 9, 9, 9, 9]],
  ])(
    'and labels without a segment, with overwriteMode %s',
    async (mode, loose) => {
      await openSideBySide();
      scene.setMode(mode);
      segmentation.removeSegment(scene.maskKey, 2);
      history.clear();
      const { labelmaps, primaryLabelmapId } =
        segmentation.state.getSegmentation(scene.maskKey).representationData
          .Labelmap;
      const { voxelManager } = cache.getImage(
        labelmaps[primaryLabelmapId].imageIds[0]
      );
      const right = [6, 7, 8, 9, 10].map((y) => y * SIZE + 11);
      for (const voxel of right) voxelManager.setAtIndex(voxel, 9);
      const read = () => ({
        ...scene.voxels(),
        loose: right.map((voxel) => voxelManager.getAtIndex(voxel)),
      });
      const before = read();
      const [trace, rows] = traces.box;
      scene.draw(trace);
      const after = {
        1: beside(before[1], rows),
        loose,
      };

      expect(read()).toEqual(after);
      expect(history.undo()).toBe(true);
      expect(read()).toEqual(before);
      expect(history.canUndo).toBe(false);
      expect(history.redo()).toBe(true);
      expect(read()).toEqual(after);
    }
  );
});
