import { cache, imageLoader } from '@cornerstonejs/core';
import { segmentation } from '../src';
import { draftFor, openStroke, visibleIn } from '../src/display/draft';
import { getOrCreateLabelmapVolume } from '../src/stateManagement/segmentation/labelmapModel';
import { history, openBrushScene, SIZE } from './brushScene';

// Real strokes where the segment has several mask images for a slice, or none,
// and where it overlaps a segment on the same layer.

let scene;
afterEach(() => scene.close());
const line = [
  [4, 8],
  [11, 8],
];
const at = (x, y) => y * SIZE + x;
const preview = () => segmentation.getPreview(scene.viewport);
const labelmap = () =>
  segmentation.state.getSegmentation(scene.key).representationData.Labelmap;
const primary = () => Object.values(labelmap().labelmaps)[0];

/** The first slice gets a second mask image, with segment 2 on it. */
async function openMerged(options) {
  scene = await openBrushScene({ slices: 2, ...options });
  const [extra] = imageLoader.createAndCacheDerivedLabelmapImages([
    scene.imageIds[0],
  ]);
  const layer = primary();
  layer.imageIds = [...layer.imageIds, extra.imageId];
  layer.referencedImageIds = [...layer.referencedImageIds, scene.imageIds[0]];
  extra.voxelManager.setAtIndex(at(6, 8), 2);
  cache.getImage(layer.imageIds[0]).voxelManager.setAtIndex(at(1, 1), 1);
  history.clear();
  return layer;
}
const stored = () => scene.state().stored;

describe('a slice with several mask images', () => {
  it.each([
    ['paint', { 1: 'more' }],
    ['sphere', { 1: 'more' }],
    ['threshold', { 1: 'more' }],
  ])('takes a stroke of %s', async (brush) => {
    await openMerged();
    const before = stored();
    scene.select(1);
    expect(scene.stroke(brush, line)).toBe(true);
    const after = stored();
    // The other image shows segment 2, which gives way like any neighbor.
    expect(after[1]).toEqual(expect.arrayContaining([at(1, 1), at(6, 8)]));
    expect(after[2]).toBeUndefined();
    expect(history.undo()).toBe(true);
    expect(stored()).toEqual(before);
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toBe(true);
    expect(stored()).toEqual(after);
  });

  it('takes an eraser, scissors and a fill', async () => {
    await openMerged();
    scene.select(2);
    expect(scene.stroke('erase', line)).toBe(true);
    expect(stored()).toEqual({ 1: [at(1, 1)] });
    expect(history.undo()).toBe(true);
    expect(stored()).toEqual({ 1: [at(1, 1)], 2: [at(6, 8)] });
    scene.cut('Rectangle', [
      [3, 3],
      [5, 5],
    ]);
    expect(stored()[2]).toEqual(expect.arrayContaining([at(4, 4), at(6, 8)]));
    expect(history.undo()).toBe(true);
    scene.select(1);
    expect(scene.fill(12, 12)).toBe(true);
    expect(stored()[1]).toContain(at(12, 12));
    expect(history.undo()).toBe(true);
    expect(stored()).toEqual({ 1: [at(1, 1)], 2: [at(6, 8)] });
  });

  it('takes a preview, and its volume shows what the neighbor loses', async () => {
    const layer = await openMerged();
    const volume = getOrCreateLabelmapVolume(layer);
    const { utilities } = require('@cornerstonejs/core');
    const drawn = () =>
      utilities.VoxelManager.forRender(volume.voxelManager).getAtIndex(
        at(6, 8)
      );
    expect(drawn()).toBe(2);
    scene.select(1);
    expect(scene.stroke('previewPaint', line)).toBe(true);
    await scene.rendered();
    expect(drawn()).toBe(0);
    const { shown } = scene.state();
    expect(shown[2]).toBeUndefined();
    expect(preview().accept()).toBe(true);
    expect(stored()).toEqual(shown);
    expect(history.undo(2)).toBe(true);
    expect(drawn()).toBe(2);
    expect(scene.state().shown).toEqual({ 1: [at(1, 1)], 2: [at(6, 8)] });
  });

  it('costs nothing when the stroke is cancelled', async () => {
    await openMerged();
    scene.select(3);
    scene.stroke('paint', [
      [13, 13],
      [13, 14],
    ]);
    const painted = stored();
    expect(history.undo()).toBe(true);
    scene.select(1);
    const before = scene.state();
    scene.press('paint', [8, 8]).move([10, 8]);
    scene.toolOf('paint').cancel(scene.viewport.element);
    expect(scene.state()).toEqual(before);
    expect(history.canUndo).toBe(false);
    // The segment has its own layer now, and nobody can tell.
    expect(scene.layerCount()).toBe(3);
    expect(history.redo()).toBe(true);
    expect(stored()).toEqual(painted);
    expect(history.undo()).toBe(true);
    expect(scene.state()).toEqual(before);
  });

  it('takes the first stroke of a number without a segment', async () => {
    await openMerged();
    const before = scene.state();
    scene.select(9);
    expect(scene.stroke('previewPaint', line)).toBe(true);
    expect(scene.state().pending).toHaveLength(1);
    expect(preview().accept()).toBe(true);
    expect(stored()[9]).toContain(at(6, 8));
    expect(stored()[2]).toBeUndefined();
    expect(history.undo(2)).toBe(true);
    expect(scene.state()).toEqual(before);
    expect(history.redo(2)).toBe(true);
    expect(stored()[9]).toContain(at(6, 8));
  });
});

it('a layer without an image for the slice gets one with the stroke', async () => {
  scene = await openBrushScene({ slices: 2 });
  const [only] = imageLoader.createAndCacheDerivedLabelmapImages([
    scene.imageIds[1],
  ]);
  const map = labelmap();
  map.labelmaps.sparse = {
    labelmapId: 'sparse',
    storageKind: 'stack',
    imageIds: [only.imageId],
    referencedImageIds: [scene.imageIds[1]],
  };
  delete map.labelmaps[primary().labelmapId].labelToSegmentIndex[3];
  map.segmentBindings[3] = { labelmapId: 'sparse', labelValue: 1 };
  map.labelmaps.sparse.labelToSegmentIndex = { 1: 3 };
  only.voxelManager.setAtIndex(at(2, 2), 1);
  history.clear();
  const before = stored();
  expect(before).toEqual({ 3: [SIZE * SIZE + at(2, 2)] });
  scene.select(3);
  expect(scene.stroke('paint', line)).toBe(true);
  expect(stored()[3]).toEqual(
    expect.arrayContaining([at(6, 8), SIZE * SIZE + at(2, 2)])
  );
  expect(history.undo()).toBe(true);
  expect(stored()).toEqual(before);
  expect(history.canUndo).toBe(false);
});

describe('with overlap allowed', () => {
  const both = expect.arrayContaining([at(4, 8), at(11, 8)]);
  const neighbor = async (index) => {
    scene = await openBrushScene({ slices: 2 });
    scene.setMode('none');
    scene.select(1);
    scene.stroke('paint', line);
    history.clear();
    scene.select(index);
    return scene.state();
  };

  it.each([
    ['a segment', 2],
    ['a number without a segment', 9],
  ])('a pending stroke of %s shows both', async (_name, index) => {
    const before = await neighbor(index);
    expect(scene.stroke('previewPaint', line)).toBe(true);
    const pending = scene.state();
    // The voxels of a number without a row are only in its marks.
    const [[owner, marks]] = pending.pending;
    expect([owner, marks]).toEqual([index, both]);
    expect(pending.shown[1]).toEqual(before.stored[1]);
    expect(preview().accept()).toBe(true);
    const after = scene.state();
    expect(after.stored).toEqual({ 1: before.stored[1], [index]: both });
    expect(history.undo()).toBe(true);
    expect(scene.state()).toEqual(pending);
    expect(preview().reject()).toBe(true);
    expect(scene.state()).toEqual(before);
    expect(history.undo()).toBe(true);
    expect(scene.state()).toEqual(pending);
    expect(history.undo()).toBe(true);
    expect(scene.state()).toEqual(before);
    expect(scene.layerCount()).toBe(1);
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toBe(true);
    expect(scene.state()).toEqual(pending);
  });

  it.each([
    ['paint', 'all of it'],
    ['sphere', 'all of it'],
    ['previewPaint', 'all of it'],
    ['paint', 'a hidden neighbor'],
  ])('a drag of %s shows both before the release: %s', async (brush, what) => {
    const before = await neighbor(2);
    if (what !== 'all of it') {
      scene.setMode('visible');
      scene.segment(1).display.forViewport(scene.viewport).setVisible(false);
    }
    const drag = scene.press(brush, line[0]);
    drag.move([8, 8]);
    const { shown } = scene.state();
    expect(shown[1]).toEqual(before.stored[1]);
    expect(shown[2]).toEqual(expect.arrayContaining([at(4, 8), at(8, 8)]));
    // The stroke goes on where the segment is stored now.
    drag.move(line[1]);
    const during = scene.state().shown;
    expect(during).toEqual({ 1: before.stored[1], 2: both });
    expect(stored()).toEqual(before.stored);
    // It is still one stroke, and not another one on the new layer.
    expect(openStroke(scene.viewport).changes.size).toBe(during[2].length);
    drag.release();
    expect(scene.state().shown).toEqual(during);
    if (brush === 'previewPaint') expect(preview().accept()).toBe(true);
    expect(stored()).toEqual(during);
    while (history.undo());
    expect(scene.state()).toEqual(before);
    expect(scene.layerCount()).toBe(1);
    while (history.redo());
    expect(stored()).toEqual(during);
  });

  it('a drag stays on its segment when another one is selected', async () => {
    const before = await neighbor(2);
    const drag = scene.press('paint', line[0]);
    scene.select(3);
    drag.move([8, 8]);
    scene.select(1);
    drag.move(line[1]);
    drag.release();
    expect(stored()).toEqual({ 1: before.stored[1], 2: both });
    expect(history.undo()).toBe(true);
    expect(history.canUndo).toBe(false);
  });

  it('a cancelled drag leaves nothing to see or to undo', async () => {
    const before = await neighbor(2);
    scene.press('paint', line[0]).move([8, 8]);
    expect(scene.layerCount()).toBe(2);
    scene.toolOf('paint').cancel(scene.viewport.element);
    expect(scene.state()).toEqual(before);
    expect(scene.layerCount()).toBe(1);
    expect(history.canUndo).toBe(false);
    scene.stroke('paint', line);
    expect(stored()).toEqual({ 1: before.stored[1], 2: both });
  });

  it('a drag beside the neighbor stays on the shared layer', async () => {
    await neighbor(2);
    const drag = scene.press('paint', [4, 15]);
    drag.move([11, 15]);
    expect(scene.layerCount()).toBe(1);
    drag.release();
    expect(stored()[2]).toContain(at(8, 15));
    expect(scene.layerCount()).toBe(1);
  });

  it('a direct stroke takes a voxel that only a pending erase hides', async () => {
    await neighbor(2);
    scene.stroke('paint', line);
    const overlap = stored();
    expect(overlap[2]).toEqual(overlap[1]);
    scene.setMode('all');
    const grid = { imageIds: scene.imageIds.slice(0, 1) };
    const runs = [0, SIZE * SIZE];
    expect(
      await segmentation.modifySegment(
        scene.segment(2),
        'remove',
        { grid, runs },
        { viewport: scene.viewport, preview: true }
      )
    ).toBe(true);
    expect(scene.state().shown).toEqual({ 1: overlap[1] });
    // Segment 1 has every voxel already. Segment 2 still has them stored.
    scene.select(1);
    scene.stroke('paint', line);
    expect(stored()).toEqual({ 1: overlap[1] });
    expect(history.undo()).toBe(true);
    expect(stored()).toEqual(overlap);
    expect(scene.state().shown[2]).toBeUndefined();
    expect(preview().reject()).toBe(true);
    expect(scene.state().shown).toEqual(overlap);
  });

  it('a direct eraser reads the stored voxel of a segment that it leaves', async () => {
    scene = await openBrushScene();
    scene.select(2);
    scene.stroke('paint', line);
    scene.select(1);
    scene.stroke('previewPaint', line);
    const { pixels, imageId } = visibleIn(scene.viewport)[0].place;
    const stroke = draftFor({
      viewport: scene.viewport,
      target: { segmentationId: scene.key, segmentIndex: 1 },
      pixels,
      imageId,
      direct: true,
    });
    const voxel = at(6, 8);
    expect(stroke.view.getAtIndex(voxel)).toBe(2);
    // This takes the pending mark, and the stored voxel is another segment's.
    expect(stroke.view.setAtIndex(voxel, 0)).toBe(true);
    expect(stroke.changes.get(voxel)).toBe(0);
    expect(stroke.view.getAtIndex(voxel)).toBe(2);
    expect(stroke.view.getScalarData()[voxel]).toBe(2);
    stroke.cancel();
  });

  it('a proposal through several slices takes voxels in each of them', async () => {
    scene = await openBrushScene({ slices: 2 });
    scene.select(2);
    scene.stroke('sphere', line);
    segmentation.helpers.moveSegmentToPrivateLabelmap(scene.key, 2);
    const both = stored()[2];
    expect(both.some((voxel) => voxel >= SIZE * SIZE)).toBe(true);
    scene.select(1);
    scene.stroke('previewIsland', line);
    const { shown, pending } = scene.state();
    const marks = pending[0][1];
    expect(marks.some((voxel) => voxel >= SIZE * SIZE)).toBe(true);
    expect(shown[2] ?? []).toEqual(both.filter((v) => !marks.includes(v)));
    expect(preview().accept()).toBe(true);
    expect(stored()).toEqual(shown);
  });

  it('a new segment is visible beside the proposal that keeps it', async () => {
    scene = await openBrushScene();
    scene.setMode('none');
    segmentation.removeSegment(scene.key, 1);
    segmentation.removeSegment(scene.key, 2);
    scene.select(3);
    scene.stroke('previewPaint', line);
    // Nobody else is there, so the proposal waits on the shared layer.
    expect(scene.layerCount()).toBe(1);
    const steps = history.cursor;
    expect(segmentation.addSegment(scene.key)).toBe(4);
    scene.stroke('paint', line);
    // The new place of the proposal takes no press.
    expect(history.cursor).toBe(steps + 2);
    const { shown, pending } = scene.state();
    expect(shown[4]).toEqual(pending[0][1]);
    expect(shown[3]).toEqual(shown[4]);
    expect(preview().accept()).toBe(true);
    expect(stored()).toEqual(shown);
    while (history.undo());
    expect([stored(), scene.layerCount()]).toEqual([{}, 1]);
    while (history.redo());
    expect(stored()).toEqual(shown);
  });

  it('a stored stroke under a proposal stays visible', async () => {
    await neighbor(2);
    scene.stroke('previewPaint', line);
    scene.select(3);
    expect(scene.stroke('paint', line)).toBe(true);
    const { shown, stored: now } = scene.state();
    expect(now[3]).toEqual(both);
    expect(shown).toEqual({ 1: now[1], 2: both, 3: now[3] });
    expect(preview().accept()).toBe(true);
    expect(stored()).toEqual(shown);
  });
});
