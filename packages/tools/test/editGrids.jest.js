import {
  cache,
  displaySetRegistry,
  imageLoader,
  metaData,
  utilities,
} from '@cornerstonejs/core';
import { segmentation } from '../src';
import {
  getLabelmaps,
  getOrCreateLabelmapVolume,
} from '../src/stateManagement/segmentation/labelmapModel';
import { defaultSegmentationStateManager as masks } from '../src/stateManagement/segmentation/SegmentationStateManager';
import {
  changed,
  closeScene,
  grid,
  history,
  imageOf,
  imagePixels,
  lastRefusal,
  layerCount,
  openScene,
  pane,
  refused,
  segment,
  segmentationId,
  shown,
  voxels,
} from './labelmapScene';

// Which voxels an edit of an application is about, and where a mask stores
// them: single images, stacks without a volume, layers with no image for a slice
// or several, and phases that miss a slice.

const { getPreview, helpers, modifySegment, modifySegments } = segmentation;
const SIZE = 16;
const layers = () => getLabelmaps(masks.getSegmentation(segmentationId));
const source = (z, group = 1) => `source:${group}:${z}`;
const images = (slices, ...runs) => ({
  grid: { imageIds: slices.map((z) => source(z)) },
  runs,
});
const draw = ({ voxelManager }, index) =>
  utilities.VoxelManager.forRender(voxelManager).getAtIndex(index);

afterEach(() => {
  jest.restoreAllMocks();
  displaySetRegistry.clear();
  closeScene();
});

/** Undo and Redo give both states back, and there is no other step. */
function expectOneStep(before, after) {
  expect(voxels()).toEqual(after);
  expect(history.undo()).toBe(true);
  expect(voxels()).toEqual(before);
  expect(history.canUndo).toBe(false);
  expect(history.redo()).toBe(true);
  expect(voxels()).toEqual(after);
}

/** Slice 1 of layer A has two mask images. Segment 3 has its own layer. */
function openMerged() {
  openScene({
    slices: 3,
    layers: { A: undefined, B: [1], C: undefined },
    segments: { 1: ['A', 1], 2: ['A', 2], 3: ['C', 1] },
  });
  const { labelmaps } =
    masks.getSegmentation(segmentationId).representationData.Labelmap;
  const { A, B } = labelmaps;
  A.imageIds = [...A.imageIds, ...B.imageIds];
  A.referencedImageIds = [...A.referencedImageIds, ...B.referencedImageIds];
  delete labelmaps.B;
  imagePixels('A', 1).setAtIndex(0, 1);
  imagePixels('B', 1).setAtIndex(1, 1);
  imagePixels('B', 1).setAtIndex(2, 2);
  imagePixels('A', 0).setAtIndex(5, 1);
  return A;
}
const MERGED = { 1: [5, 16, 17], 2: [18] };

describe('a layer with several mask images for a slice', () => {
  it.each([
    ['all', 'add', [18, 40], { 1: [5, 16, 17, 18, 40] }],
    ['none', 'add', [18, 40], { 1: [5, 16, 17, 18, 40], 2: [18] }],
    ['all', 'set', [18], { 1: [18] }],
    ['none', 'set', [18], { 1: [18], 2: [18] }],
    ['all', 'remove', [16, 18], { 1: [5, 17], 2: [18] }],
    ['none', 'remove', [16, 18], { 1: [5, 17], 2: [18] }],
  ])(
    'with %s, takes %s as a stored edit and as a preview',
    async (overwriteMode, operation, marks, after) => {
      openMerged();
      const edit = (options) =>
        modifySegment(segment(1), operation, imageOf(marks, 3), {
          overwriteMode,
          ...options,
        });
      expect(await edit()).toBe(true);
      expectOneStep(MERGED, after);
      history.undo();

      const viewport = pane();
      expect(await edit({ preview: true, viewport })).toBe(true);
      expect(shown()).toEqual(after);
      expect(voxels()).toEqual(MERGED);
      expect(getPreview(viewport).accept()).toBe(true);
      expect(voxels()).toEqual(after);
      expect(history.undo()).toBe(true);
      expect(shown()).toEqual(after);
      expect(voxels()).toEqual(MERGED);
      expect(history.undo()).toBe(true);
      expect(shown()).toEqual(MERGED);
      expect(history.canUndo).toBe(false);
      expect(history.redo(2)).toBe(true);
      expect(voxels()).toEqual(after);
      expect(refused).not.toHaveBeenCalled();
    }
  );

  it('erases in place, because every image tells what it holds', async () => {
    openMerged();
    await modifySegment(segment(1), 'remove', imageOf([16, 17], 3));
    expect(layerCount()).toBe(2);
    expect(imagePixels('A', 1).getAtIndex(0)).toBe(0);
    expect(imagePixels('B', 1).getAtIndex(1)).toBe(0);
  });

  it('needs no other layer for voxels that the segment has already', async () => {
    openMerged();
    expect(await modifySegment(segment(1), 'add', imageOf([16, 17], 3))).toBe(
      false
    );
    expect(layerCount()).toBe(2);
    // Another image shows a segment over one of them.
    imagePixels('B', 1).setAtIndex(0, 2);
    expect(await modifySegment(segment(1), 'add', imageOf([16, 17], 3))).toBe(
      true
    );
    expect(voxels()).toEqual(MERGED);
    expect(layerCount()).toBe(2);
  });

  it('shows on the volume what a preview takes from one of the images', async () => {
    const layer = openMerged();
    imagePixels('A', 1).setAtIndex(2, 1);
    const volume = getOrCreateLabelmapVolume(layer);
    expect([16, 17, 18].map((i) => draw(volume, i))).toEqual([1, 1, 2]);
    const viewport = pane();
    const options = { preview: true, viewport };
    await modifySegment(segment(2), 'remove', imageOf([18], 3), options);
    // The label of the other image shows where segment 2 leaves.
    expect([16, 17, 18].map((i) => draw(volume, i))).toEqual([1, 1, 1]);
    expect(getPreview(viewport).reject()).toBe(true);
    await modifySegment(segment(3), 'add', imageOf([17, 18], 3), options);
    expect([16, 17, 18].map((i) => draw(volume, i))).toEqual([1, 0, 0]);
    expect(draw(volume, 5)).toBe(1);
    expect(getPreview(viewport).reject()).toBe(true);
    expect([16, 17].map((i) => draw(volume, i))).toEqual([1, 1]);
  });

  it('uncovers the label of another image where only one of them loses the voxel', async () => {
    const layer = openMerged();
    imagePixels('A', 1).setAtIndex(2, 1);
    const volume = getOrCreateLabelmapVolume(layer);
    const viewport = pane();
    // Segment 1 is hidden, so it keeps what is under segment 2.
    segment(1).display.forViewport(viewport).setVisible(false);
    const options = { preview: true, viewport, overwriteMode: 'visible' };
    for (let round = 0; round < 2; round++) {
      await modifySegment(segment(3), 'add', imageOf([5, 18], 3), options);
      expect([5, 18].map((i) => draw(volume, i))).toEqual([1, 1]);
      expect(getPreview(viewport).reject()).toBe(true);
      expect([5, 18].map((i) => draw(volume, i))).toEqual([1, 2]);
    }
  });

  it('shows a loss on a slice with one image each time it is proposed', async () => {
    const layer = openMerged();
    const volume = getOrCreateLabelmapVolume(layer);
    const viewport = pane();
    const options = { preview: true, viewport };
    for (let round = 0; round < 2; round++) {
      for (const index of [2, 3]) {
        await modifySegment(segment(index), 'add', imageOf([5], 3), options);
        expect(draw(volume, 5)).toBe(0);
        expect(getPreview(viewport).reject()).toBe(true);
        expect(draw(volume, 5)).toBe(1);
      }
      // The volume as a whole is the grid here, and one image below.
      await modifySegment(segment(3), 'add', images([0], 5, 6), options);
      expect(draw(volume, 5)).toBe(0);
      expect(getPreview(viewport).reject()).toBe(true);
    }
  });

  it('grows from seeds only into voxels that no neighbor of the layer has', () => {
    openMerged();
    const {
      volumeEdit,
    } = require('../src/utilities/segmentation/labelmapWrite');
    const edit = volumeEdit({ segmentationId, segmentIndex: 1 });
    const slices = new Set([1]);
    const visit = (_slice, { paint }) => [1, 2, 3].forEach(paint);
    const policy = new Set();
    expect(
      edit.commit([{ marks: { slices, visit }, scope: 'background', policy }])
    ).toBe(true);
    expect(voxels()).toEqual({ 1: [5, 16, 17, 19], 2: [18] });
  });

  it('honors a lock on any of the images', async () => {
    openMerged();
    segment(2).lock();
    history.clear();
    expect(await modifySegment(segment(1), 'add', imageOf([18, 19], 3))).toBe(
      true
    );
    expect(voxels()).toEqual({ 1: [5, 16, 17, 19], 2: [18] });
    expect(await modifySegment(segment(1), 'add', imageOf([18], 3))).toBe(
      false
    );
    expect(lastRefusal()).toBe('locked');
  });

  it('gives a calculation the voxels of every image', async () => {
    openMerged();
    const at = (mask) => [...mask.keys()].filter((i) => mask[i]);
    expect(
      await modifySegment(segment(1), 'set', ({ mask, imageIds }, others) => {
        expect(at(mask)).toEqual(MERGED[1]);
        expect(at(others())).toEqual(MERGED[2]);
        expect(imageIds).toEqual([0, 1, 2].map((z) => source(z)));
        return mask.fill(1, 20, 22);
      })
    ).toBe(true);
    expect(voxels()).toEqual({ 1: [5, 16, 17, 20, 21], 2: [18] });
  });

  it('refuses a calculation when its volume was dropped meanwhile', async () => {
    openMerged();
    expect(
      await modifySegment(segment(1), 'add', async ({ mask }) => {
        await undefined;
        cache.purgeVolumeCache();
        return mask.fill(1);
      })
    ).toBe(false);
    expect(lastRefusal()).toBe('changedWhileRunning');
    expect(voxels()).toEqual(MERGED);
  });

  it('refuses a calculation when one of the images changed meanwhile', async () => {
    openMerged();
    expect(
      await modifySegment(segment(1), 'add', async ({ mask }) => {
        await undefined;
        imagePixels('B', 1).setAtIndex(9, 2);
        return mask.fill(1);
      })
    ).toBe(false);
    expect(lastRefusal()).toBe('changedWhileRunning');
    expect(voxels()).toEqual({ ...MERGED, 2: [18, 25] });
    expect(layerCount()).toBe(2);
  });
});

describe('a layer for some slices', () => {
  const open = () =>
    openScene({
      slices: 3,
      layers: { A: undefined, C: [2] },
      segments: { 1: ['A', 1], 2: ['A', 2], 3: ['C', 1] },
    });

  it('gives way to a wider one for a slice that it lacks', async () => {
    open();
    imagePixels('C', 2).setAtIndex(1, 1);
    const before = voxels();
    expect(await modifySegment(segment(3), 'add', imageOf([4, 40], 3))).toBe(
      true
    );
    expectOneStep(before, { 3: [4, 33, 40] });
    // It has every slice of the mask now.
    expect(layers().at(-1).imageIds).toHaveLength(3);
  });

  it('gives a calculation the slices of the whole mask', async () => {
    open();
    await modifySegment(segment(3), 'add', ({ mask, dimensions }) => {
      expect(dimensions).toEqual([4, 4, 3]);
      return mask.fill(1, 3, 4);
    });
    expect(voxels()).toEqual({ 3: [3] });
  });

  it('refreshes the slices of each volume that changed', async () => {
    open();
    const told = () => changed.mock.lastCall[0].detail.modifiedSlicesToUse;
    layers().forEach((layer) => getOrCreateLabelmapVolume(layer));
    await modifySegment(segment(1), 'add', imageOf([20, 40], 3));
    expect(told()).toEqual([1, 2]);
    await modifySegment(segment(1), 'remove', images([2], 8, 9));
    expect(told()).toEqual([2]);
    // Slice 2 of the mask is slice 0 of the other volume.
    await modifySegment(segment(3), 'add', imageOf([41], 3));
    expect(told()).toEqual([0]);
    await modifySegment(segment(1), 'add', imageOf([41], 3));
    expect(told()).toBeUndefined();
  });

  it('keeps a voxel that an application put on a slice it did not have', async () => {
    open();
    imagePixels('C', 2).setAtIndex(1, 1);
    await modifySegment(segment(3), 'add', imageOf([4], 3));
    const own = layers().at(-1);
    const middle = own.referencedImageIds.indexOf(source(1));
    cache.getImage(own.imageIds[middle]).voxelManager.setAtIndex(7, 1);
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual({ 3: [23, 33] });
    expect(history.redo()).toBe(true);
    expect(voxels()).toEqual({ 3: [4, 23, 33] });
  });

  it('leaves a segment out of a proposal where it was changed since', async () => {
    open();
    const viewport = pane();
    const edits = [1, 3].map((index) => ({
      target: segment(index),
      operation: 'add',
      input: imageOf(index === 3 ? [36, 40] : [4, 41], 3),
    }));
    await modifySegments(edits, { preview: true, viewport });
    expect(getPreview(viewport).accept()).toBe(true);
    imagePixels('C', 2).setAtIndex(8, 0);
    expect(history.undo()).toBe(true);
    expect(shown()).toEqual({ 1: [4, 41], 3: [36] });
  });

  it('stays for the slices that it has', async () => {
    open();
    expect(await modifySegment(segment(3), 'set', imageOf([40], 3))).toBe(true);
    expect(layerCount()).toBe(2);
    expect(imagePixels('C', 2).getAtIndex(8)).toBe(1);
  });

  it('is part of a group and of its preview', async () => {
    open();
    const viewport = pane();
    const edits = [3, 1].map((index) => ({
      target: segment(index),
      operation: 'set',
      input: imageOf(index === 3 ? [4, 40] : [5, 41], 3),
    }));
    const after = { 1: [5, 41], 3: [4, 40] };
    expect(await modifySegments(edits, { preview: true, viewport })).toBe(true);
    expect(shown()).toEqual(after);
    expect(getPreview(viewport).accept()).toBe(true);
    expect(voxels()).toEqual(after);
    expect(history.undo(2)).toBe(true);
    expect(voxels()).toEqual({});
    expect(history.canUndo).toBe(false);
  });

  it('takes a copy with more slices', () => {
    open();
    imagePixels('A', 0).setAtIndex(3, 1);
    imagePixels('A', 2).setAtIndex(4, 1);
    const target = (segmentIndex) => ({ segmentationId, segmentIndex });
    const before = voxels();
    expect(segmentation.copySegment({ from: target(1), to: target(3) })).toBe(
      3
    );
    expectOneStep(before, { 1: [3, 36], 3: [3, 36] });
  });
});

describe('a group', () => {
  it('shows later edits of a segment above earlier ones', async () => {
    openScene({ slices: 3 });
    const viewport = pane();
    const range = (from, to) =>
      Array.from({ length: to - from }, (_, i) => from + i);
    const set = (from, to) => ({
      target: segment(2),
      operation: 'set',
      input: imageOf(range(from, to), 3),
    });
    // The later one is the first with a mark on slice 0.
    await modifySegments([set(16, 34), set(14, 33)], {
      preview: true,
      viewport,
    });
    expect(shown()).toEqual({ 2: range(14, 33) });
    expect(getPreview(viewport).accept()).toBe(true);
    expect(voxels()).toEqual({ 2: range(14, 33) });
  });

  it('without an effect in the end shows nothing', async () => {
    openScene();
    const edits = ['add', 'remove'].map((operation) => ({
      target: segment(1),
      operation,
      input: imageOf([1, 2]),
    }));
    const viewport = pane();
    for (const preview of [false, true])
      expect(await modifySegments(edits, { preview, viewport })).toBe(false);
    expect(getPreview(viewport)).toBeUndefined();
    expect(history.canUndo).toBe(false);
  });

  it('shows an earlier part again where a later one gives up', async () => {
    openScene({ slices: 3 });
    const viewport = pane();
    const add = (index, ...marks) => ({
      target: segment(index),
      operation: 'add',
      input: imageOf(marks, 3),
    });
    await modifySegments([add(1, 4, 5), add(2, 5, 6)], {
      preview: true,
      viewport,
    });
    expect(shown()).toEqual({ 1: [4], 2: [5, 6] });
    // A stored edit of segment 2 decides about all of its voxels.
    await modifySegment(segment(2), 'set', imageOf([9], 3));
    const rest = { 1: [4, 5], 2: [9] };
    expect(shown()).toEqual(rest);
    expect(getPreview(viewport).accept()).toBe(true);
    expect(voxels()).toEqual(rest);
  });

  it('moves a segment on every image, also where it is only a neighbor', async () => {
    openScene({
      slices: 3,
      gap: true,
      layers: { A: undefined, C: [2] },
      segments: { 1: ['A', 1], 3: ['C', 1] },
    });
    imagePixels('C', 2).setAtIndex(8, 1);
    imagePixels('C', 2).setAtIndex(9, 1);
    const before = voxels();
    // Segment 3 needs slice 1, and segment 1 takes a voxel of slice 2.
    const edit = (index, ...run) => ({
      target: segment(index),
      operation: 'add',
      input: images([2, 1], ...run),
    });
    expect(await modifySegments([edit(3, 18, 19), edit(1, 8, 9)])).toBe(true);
    expectOneStep(before, { 1: [40], 3: [18, 41] });
  });
});

describe('images as the grid', () => {
  it('edits one image without a volume', async () => {
    openScene({ slices: 3 });
    expect(await modifySegment(segment(1), 'add', images([1], 2, 4))).toBe(
      true
    );
    expect(cache.getVolumes()).toEqual([]);
    expectOneStep({}, { 1: [18, 19] });
    // The one slice that changed is not slice 0 of a volume.
    expect(changed.mock.calls[0][0].detail.modifiedSlicesToUse).toBeUndefined();
  });

  it('sets the shape on the named images and keeps the others', async () => {
    openScene({ slices: 3 });
    for (const z of [0, 1, 2]) imagePixels('A', z).setAtIndex(z, 1);
    const data = new Uint8Array(2 * SIZE);
    data[7] = data[SIZE + 8] = 1;
    const input = { grid: { imageIds: [source(2), source(0)] }, data };
    expect(await modifySegment(segment(1), 'set', input)).toBe(true);
    // The order of the slices is the one of the caller.
    expect(voxels()).toEqual({ 1: [8, 17, 39] });
  });

  it('edits images that are no regular grid, with a preview', async () => {
    openScene({ slices: 3, gap: true });
    const viewport = pane('pane', undefined, source(2));
    expect(
      await modifySegment(segment(1), 'add', images([0, 2], 1, 2, 17, 19), {
        preview: true,
        viewport,
      })
    ).toBe(true);
    expect(shown()).toEqual({ 1: [1, 33, 34] });
    expect(getPreview(viewport).accept()).toBe(true);
    expect(voxels()).toEqual({ 1: [1, 33, 34] });
    expect(history.undo(2)).toBe(true);
    expect(voxels()).toEqual({});
    expect(history.canUndo).toBe(false);
  });

  it('leaves out what an application changed, on the image of that change', async () => {
    openScene({ slices: 3, gap: true });
    const viewport = pane('pane', undefined, source(2));
    await modifySegment(segment(1), 'add', images([0, 2], 4, 6, 20, 22), {
      preview: true,
      viewport,
    });
    expect(getPreview(viewport).accept()).toBe(true);
    // The other image has a mark at the same place, and it is still ours.
    imagePixels('A', 2).setAtIndex(4, 2);
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual({ 2: [36] });
    expect(shown()).toEqual({ 1: [4, 5, 37], 2: [36] });
    expect(getPreview(viewport).accept()).toBe(true);
    expect(voxels()).toEqual({ 1: [4, 5, 37], 2: [36] });
  });

  it('runs a calculation on images that are no regular grid', async () => {
    openScene({ slices: 1 });
    await modifySegment(segment(1), 'add', ({ mask }) => mask.fill(1, 2, 3));
    expect(voxels()).toEqual({ 1: [2] });
    // One image needs no volume.
    expect(cache.getVolumes()).toEqual([]);
    closeScene();

    openScene({ slices: 3, gap: true });
    imagePixels('A', 2).setAtIndex(3, 1);
    expect(
      await modifySegment(segment(1), 'add', async (input) => {
        expect(input.dimensions).toEqual([4, 4, 3]);
        expect(input.imageIds).toEqual([0, 1, 2].map((z) => source(z)));
        // There is no origin or spacing for all of them together.
        expect(input.spacing).toBeUndefined();
        expect(input.mask[35]).toBe(1);
        await undefined;
        return input.mask.fill(1, 16, 18);
      })
    ).toBe(true);
    expect(voxels()).toEqual({ 1: [16, 17, 35] });
  });

  it('edits an image without a place in the patient', async () => {
    const plain = (id, referencedImageId) =>
      imageLoader.createAndCacheLocalImage(id, {
        dimensions: [4, 4],
        spacing: [1, 1],
        origin: [0, 0, 0],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        referencedImageId,
        scalarData: new Uint8Array(SIZE),
      });
    openScene({ slices: 1 });
    plain('xray');
    plain('xray-mask', 'xray');
    const get = metaData.get;
    jest
      .spyOn(metaData, 'get')
      .mockImplementation((type, id) =>
        type === 'imagePlaneModule' && String(id).startsWith('xray')
          ? undefined
          : get(type, id)
      );
    segmentation.addSegmentations([
      {
        segmentationId: 'xray',
        segments: { 1: {} },
        representation: {
          type: 'Labelmap',
          data: { imageIds: ['xray-mask'], referencedImageIds: ['xray'] },
        },
      },
    ]);
    const bone = segmentation.get('xray').segment(1);
    const pixels = cache.getImage('xray-mask').voxelManager;
    expect(
      await modifySegment(bone, 'add', {
        grid: { imageIds: ['xray'] },
        runs: [3, 5],
      })
    ).toBe(true);
    expect(
      await modifySegment(bone, 'add', ({ mask }) => mask.fill(1, 9, 10))
    ).toBe(true);
    expect(
      [...pixels.getScalarData().keys()].filter((i) => pixels.getAtIndex(i))
    ).toEqual([3, 4, 9]);
  });

  it('takes the mask images too, and one plane as a grid', async () => {
    openScene({ slices: 3 });
    expect(
      await modifySegment(segment(1), 'add', {
        grid: { imageIds: ['A:1:2'] },
        runs: [0, 1],
      })
    ).toBe(true);
    const plane = { ...grid(1), origin: [0, 0, 1], spacing: [1, 1, 7] };
    expect(
      await modifySegment(segment(1), 'set', {
        grid: plane,
        data: new Uint8Array(SIZE).fill(1, 4, 5),
      })
    ).toBe(true);
    expect(voxels()).toEqual({ 1: [20, 32] });
  });

  it.each([
    ['an unknown image', [source(7)], 'no mask image'],
    ['the same image twice', [source(0), source(0)], 'only once'],
    ['no image', [], 'at least one'],
    ['images of two phases', [source(0, 1), source(0, 2)], 'one time point'],
  ])('rejects %s before anything changes', async (_name, imageIds, message) => {
    openScene({ groups: 2 });
    await expect(
      modifySegment(segment(1), 'add', { grid: { imageIds }, runs: [0, 1] })
    ).rejects.toThrow(message);
    expect([voxels(1), voxels(2)]).toEqual([{}, {}]);
    expect(history.canUndo).toBe(false);
  });

  it('rejects data of another size', async () => {
    openScene({ slices: 3 });
    const grid = { imageIds: [source(0), source(1)] };
    await expect(
      modifySegment(segment(1), 'set', { grid, data: new Uint8Array(SIZE) })
    ).rejects.toThrow(RangeError);
    await expect(
      modifySegment(segment(1), 'add', { grid, runs: [30, 33] })
    ).rejects.toThrow(RangeError);
    await expect(
      modifySegment(segment(1), 'add', { runs: [0, 1] })
    ).rejects.toThrow('grid');
    expect(voxels()).toEqual({});
  });
});

describe('a layer for some slices under a proposal', () => {
  it('gives and takes voxels by slice, not by the place in its volume', async () => {
    // Slice 2 of the mask is slice 1 of the volume of layer C.
    openScene({
      slices: 3,
      layers: { A: undefined, C: [0, 2] },
      segments: { 1: ['A', 1], 3: ['C', 1] },
    });
    const viewport = pane();
    const [, sparse] = layers();
    const { draftFor } = require('../src/display/draft');
    const stroke = draftFor({
      viewport,
      target: { segmentationId, segmentIndex: 3 },
      pixels: getOrCreateLabelmapVolume(sparse).voxelManager,
      volumeId: sparse.geometryVolumeId,
    });
    for (const index of [2, 3, 18, 19]) stroke.view.setAtIndex(index, 1);
    stroke.finishStroke();
    expect(shown()).toEqual({ 3: [2, 3, 34, 35] });
    // An edit on the wide grid wins one voxel of the last slice.
    expect(await modifySegment(segment(1), 'add', imageOf([34], 3))).toBe(true);
    expect(shown()).toEqual({ 1: [34], 3: [2, 3, 35] });
    expect(getPreview(viewport).accept()).toBe(true);
    expect(voxels()).toEqual({ 1: [34], 3: [2, 3, 35] });
    expect(history.undo(3)).toBe(true);
    expect(shown()).toEqual({});
    expect(history.redo(3)).toBe(true);
    expect(voxels()).toEqual({ 1: [34], 3: [2, 3, 35] });
  });
});

describe('time points', () => {
  it('are named by the images, whatever a pane shows', async () => {
    openScene({ groups: 2 });
    const viewport = pane('first', 1);
    const input = { grid: { imageIds: [source(1, 2)] }, runs: [3, 4] };
    expect(await modifySegment(segment(1), 'add', input, { viewport })).toBe(
      true
    );
    expect([voxels(1), voxels(2)]).toEqual([{}, { 1: [19] }]);
    expect(changed.mock.calls[0][0].detail.dimensionGroupNumber).toBe(2);
    // An explicit number has to agree.
    expect(
      await modifySegment(segment(1), 'add', input, { dimensionGroupNumber: 1 })
    ).toBe(false);
    expect(lastRefusal()).toBe('scope');
  });

  it('are asked for when several images lie on a plane', async () => {
    openScene({ groups: 2 });
    const input = { grid: grid(1), runs: [3, 4] };
    expect(await modifySegment(segment(1), 'add', input)).toBe(false);
    expect(lastRefusal()).toBe('scope');
    expect(
      await modifySegment(segment(1), 'add', input, { dimensionGroupNumber: 2 })
    ).toBe(true);
    expect([voxels(1), voxels(2)]).toEqual([{}, { 1: [3] }]);
  });

  /** The mask has no image for slice 1 of phase 2. The series has one. */
  function openUneven() {
    openScene({
      slices: 3,
      groups: 2,
      layers: { A: undefined, C: undefined },
      segments: { 1: ['A', 1], 2: ['A', 2], 3: ['C', 1] },
    });
    const all = layers()[0].referencedImageIds.slice();
    displaySetRegistry.add('series', { imageIds: all });
    for (const layer of layers()) {
      layer.imageIds = layer.imageIds.filter((_, n) => n !== 4);
      layer.referencedImageIds = all.filter((_, n) => n !== 4);
    }
  }

  it('never take the image of another phase for a slice that they miss', async () => {
    openUneven();
    imagePixels('A', 1, 1).setAtIndex(0, 1);
    imagePixels('A', 2, 2).setAtIndex(1, 1);
    const volume = getOrCreateLabelmapVolume(layers()[0]);
    expect(volume.dimensions).toEqual([4, 4, 3]);
    expect(volume.getDimensionGroupSliceImageIds(2)).toEqual([
      'A:2:0',
      undefined,
      'A:2:2',
    ]);
    expect(volume.getDimensionGroupImageIds(2)).toEqual(['A:2:0', 'A:2:2']);
    const second = utilities.getViewportVolume(
      pane('second', 2),
      volume
    ).voxelManager;
    expect([16, 33].map((i) => second.getAtIndex(i) || 0)).toEqual([0, 1]);

    // A region that needs the slice is refused as a whole.
    const phase = { dimensionGroupNumber: 2 };
    expect(
      await modifySegment(segment(1), 'add', imageOf([4, 20], 3), phase)
    ).toBe(false);
    expect(lastRefusal()).toBe('imageUnavailable');
    expect(
      await modifySegment(segment(1), 'add', imageOf([4, 20], 3), {
        ...phase,
        preview: true,
      })
    ).toBe(false);
    const alone = { ...phase, preview: true, overwriteMode: 'none' };
    expect(
      await modifySegment(segment(1), 'set', imageOf([4, 20], 3), alone)
    ).toBe(false);
    expect(lastRefusal()).toBe('imageUnavailable');
    expect(history.canUndo).toBe(false);
    // Without a mark there, the grid of the whole series is fine.
    expect(
      await modifySegment(segment(1), 'set', imageOf([4, 34], 3), phase)
    ).toBe(true);
    expect([voxels(1), voxels(2)]).toEqual([{ 1: [16] }, { 1: [4, 34] }]);
  });

  it('give a segment a wider layer when only its own one misses a slice', async () => {
    openUneven();
    const [A, C] = layers();
    A.imageIds = ['A:1:0', 'A:1:1', 'A:1:2', 'A:2:0', 'A:2:1', 'A:2:2'];
    A.referencedImageIds = A.imageIds.map((id) => id.replace('A', 'source'));
    expect(C.imageIds).toHaveLength(5);
    const phase = { dimensionGroupNumber: 2 };
    expect(
      await modifySegment(segment(3), 'add', imageOf([4, 20], 3), phase)
    ).toBe(true);
    expect([voxels(1), voxels(2)]).toEqual([{}, { 3: [4, 20] }]);
    expect(history.undo()).toBe(true);
    expect([voxels(1), voxels(2)]).toEqual([{}, {}]);
  });

  it('tell a calculation which slices they miss', async () => {
    openUneven();
    const viewport = pane('second', 2);
    const run = (index) =>
      modifySegment(
        segment(3),
        'add',
        async ({ mask, imageIds }) => {
          expect(imageIds).toEqual([source(0, 2), undefined, source(2, 2)]);
          await undefined;
          mask[index] = 1;
          return mask;
        },
        { viewport, overwriteMode: 'none', preview: true }
      );
    expect(await run(20)).toBe(false);
    expect(lastRefusal()).toBe('imageUnavailable');
    expect(await run(40)).toBe(true);
    expect([shown(1), shown(2)]).toEqual([{}, { 3: [40] }]);
    expect(getPreview(viewport).accept()).toBe(true);
    expect(history.undo(2)).toBe(true);
    expect([shown(1), shown(2)]).toEqual([{}, {}]);
  });

  it('keep their gaps when a segment gets its own layer', async () => {
    openUneven();
    imagePixels('A', 0, 2).setAtIndex(3, 2);
    imagePixels('A', 1, 1).setAtIndex(5, 1);
    const options = { dimensionGroupNumber: 2, overwriteMode: 'none' };
    expect(
      await modifySegment(segment(1), 'add', imageOf([3, 35], 3), options)
    ).toBe(true);
    expect(layers().at(-1).referencedImageIds).not.toContain(source(1, 2));
    expect([voxels(1), voxels(2)]).toEqual([
      { 1: [21] },
      { 1: [3, 35], 2: [3] },
    ]);
    expect(history.undo()).toBe(true);
    expect([voxels(1), voxels(2)]).toEqual([{ 1: [21] }, { 2: [3] }]);
  });
});

describe('labels above 255', () => {
  it('survive a preview, an overlap and a layer of the wrong type', async () => {
    openScene({
      wide: true,
      layers: { A: undefined, B: undefined },
      segments: { 1: ['A', 300], 2: ['A', 700], 3: ['B', 301] },
    });
    imagePixels('A').setAtIndex(0, 700);
    const viewport = pane();
    await modifySegment(segment(1), 'add', imageOf([0, 1]), {
      preview: true,
      overwriteMode: 'none',
      viewport,
    });
    expect(shown()).toEqual({ 1: [0, 1], 2: [0] });
    expect(getPreview(viewport).accept()).toBe(true);
    expect(voxels()).toEqual({ 1: [0, 1], 2: [0] });
    // One image of the layer can hold bytes only.
    const bytes = cache.getImage('B:1:1');
    bytes.voxelManager = utilities.VoxelManager.createImageVoxelManager({
      width: 4,
      height: 4,
      scalarData: new Uint8Array(SIZE),
      numberOfComponents: 1,
    });
    expect(await modifySegment(segment(3), 'add', imageOf([2, 20]))).toBe(true);
    expect(voxels()).toEqual({ 1: [0, 1], 2: [0], 3: [2, 20] });
    expect(history.undo()).toBe(true);
    expect(voxels()[3]).toBeUndefined();
  });
});

describe('a segment after the last label of a byte', () => {
  const FULL = 255;
  const full = Object.fromEntries(
    Array.from({ length: FULL }, (_, i) => [i + 1, ['A', i + 1]])
  );
  const image = imageOf([3, 4, 20]);
  const add = (index, options) =>
    segmentation.modifySegment(segment(index), 'add', image, options);

  it('is stored in the time point of the edit', async () => {
    openScene({ groups: 2, segments: full });
    expect(await add(FULL, { dimensionGroupNumber: 1 })).toBe(true);
    expect(segmentation.addSegment(segmentationId)).toBe(FULL + 1);
    expect(await add(FULL + 1, { dimensionGroupNumber: 2 })).toBe(true);
    const before = [{ [FULL]: [3, 4, 20] }, { [FULL + 1]: [3, 4, 20] }];
    expect([voxels(1), voxels(2)]).toEqual(before);
    expect(await add(FULL + 1, { dimensionGroupNumber: 1 })).toBe(true);
    expect([voxels(1), voxels(2)]).toEqual([before[1], before[1]]);
    expect(history.undo(2)).toBe(true);
    expect([voxels(1), voxels(2)]).toEqual([before[0], {}]);
    expect(history.redo(2)).toBe(true);
    expect([voxels(1), voxels(2)]).toEqual([before[1], before[1]]);
  });

  it('has one image for each slice, also beside several or none', async () => {
    openScene({
      slices: 3,
      layers: { A: [0, 1], B: undefined },
      segments: { ...full, 200: ['B', 200] },
    });
    const { labelmaps } =
      masks.getSegmentation(segmentationId).representationData.Labelmap;
    // The first slice gets a second image, and the last one has none here.
    labelmaps.A.imageIds = [...labelmaps.A.imageIds, 'B:1:0'];
    labelmaps.A.referencedImageIds = [
      ...labelmaps.A.referencedImageIds,
      'source:1:0',
    ];
    labelmaps.B.imageIds = labelmaps.B.imageIds.slice(1);
    labelmaps.B.referencedImageIds = labelmaps.B.referencedImageIds.slice(1);
    expect(segmentation.addSegment(segmentationId, { segmentIndex: 300 })).toBe(
      300
    );
    // Label 200 of the first layer is still free.
    expect(segmentation.addSegment(segmentationId, { segmentIndex: 301 })).toBe(
      301
    );
    const place = (index) =>
      masks.getSegmentation(segmentationId).representationData.Labelmap
        .segmentBindings[index];
    expect(place(300)).toEqual({ labelmapId: 'A', labelValue: 200 });
    const { labelmapId } = place(301);
    expect(['A', 'B']).not.toContain(labelmapId);
    expect(
      masks.getSegmentation(segmentationId).representationData.Labelmap
        .labelmaps[labelmapId].referencedImageIds
    ).toEqual(['source:1:0', 'source:1:1', 'source:1:2']);
    const indices = [3, 20, 40];
    expect(
      await segmentation.modifySegment(segment(301), 'add', imageOf(indices, 3))
    ).toBe(true);
    expect(voxels()[301]).toEqual(indices);
    expect(history.undo(3)).toBe(true);
    expect(segment(301)).toBeUndefined();
    expect(voxels()).toEqual({});
  });

  it('is refused when the library cannot add a layer', () => {
    openScene({ segments: full });
    // Nobody knows what this image holds, or how large it is.
    const [first] =
      masks.getSegmentation(segmentationId).representationData.Labelmap
        .labelmaps.A.imageIds;
    cache.removeImageLoadObject(first, { force: true });
    expect(() => segmentation.addSegment(segmentationId)).toThrow(RangeError);
    expect(segment(FULL + 1)).toBeUndefined();
    expect(layerCount()).toBe(1);
    expect(history.canUndo).toBe(false);
  });
});

describe('another layer that changes under a proposal', () => {
  const open = async () => {
    openScene({
      layers: { A: undefined, C: undefined },
      segments: { 1: ['A', 1], 2: ['C', 1] },
    });
    imagePixels('C').setAtIndex(5, 1);
    for (const layer of layers()) getOrCreateLabelmapVolume(layer);
    const viewport = pane();
    expect(
      await modifySegment(segment(1), 'add', images([0], 4, 7), {
        viewport,
        preview: true,
      })
    ).toBe(true);
    return viewport;
  };
  const other = () => getOrCreateLabelmapVolume(layers()[1]);

  it('shows the loss on a volume that is made again', async () => {
    await open();
    const before = other();
    expect(draw(before, 5)).toBe(0);
    cache.removeVolumeLoadObject(before.volumeId);
    const volume = other();
    expect(volume).not.toBe(before);
    await Promise.resolve();
    expect(draw(volume, 5)).toBe(0);
    // Undo closed the proposal while the cache dropped the volume once more.
    expect(history.undo()).toBe(true);
    expect(draw(volume, 5)).toBe(1);
    cache.removeVolumeLoadObject(volume.volumeId);
    const last = other();
    expect(history.redo()).toBe(true);
    expect(draw(last, 5)).toBe(0);
    expect(utilities.VoxelManager.forRender(volume.voxelManager)).toBe(
      volume.voxelManager
    );
  });

  it('takes the voxels of an image that the application puts there', async () => {
    const viewport = await open();
    const [layer] = layers().slice(1);
    imageLoader.createAndCacheLocalImage('C:1:9', {
      dimensions: [4, 4],
      spacing: [1, 1],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      frameOfReferenceUID: 'frame',
      referencedImageId: source(0),
      scalarData: Uint8Array.from({ length: SIZE }, (_, i) => Number(i > 3)),
    });
    cache.getImage('C:1:0').voxelManager = cache.getImage('C:1:9').voxelManager;
    if (layer.geometryVolumeId)
      cache.removeVolumeLoadObject(layer.geometryVolumeId);
    expect(getPreview(viewport)).toBeDefined();
    const after = { 1: [4, 5, 6], 2: [7, 8, 9, 10, 11, 12, 13, 14, 15] };
    expect({ ...shown(), 1: after[1] }).toEqual(after);
    expect(getPreview(viewport).accept()).toBe(true);
    expect(voxels()).toEqual(after);
  });
});

describe('a layer that the library adds', () => {
  const cached = () =>
    [...layers().flatMap(({ imageIds }) => imageIds)].filter((id) =>
      cache.getImage(id)
    ).length;

  it('leaves nothing behind when it cannot be made', async () => {
    openMerged();
    const viewport = pane();
    // Nobody can tell what this image holds.
    cache.removeImageLoadObject('A:1:0', { force: true });
    const count = cache.getCacheSize();
    for (const preview of [false, true]) {
      expect(
        await modifySegment(segment(1), 'add', images([1], 5, 6), {
          preview,
          viewport,
        })
      ).toBe(false);
      expect(lastRefusal()).toBe('representation');
    }
    expect(layerCount()).toBe(2);
    expect(cache.getCacheSize()).toBe(count);
    expect(history.canUndo).toBe(false);
    expect(getPreview(viewport)).toBeUndefined();
  });

  it('leaves no image when the old layer has one of another size', async () => {
    openScene({ slices: 2 });
    const image = cache.getImage('A:1:1');
    image.voxelManager = utilities.VoxelManager.createImageVoxelManager({
      width: 2,
      height: 2,
      scalarData: new Uint8Array(4),
      numberOfComponents: 1,
    });
    imagePixels('A').setAtIndex(3, 2);
    const count = cache.getCacheSize();
    const options = { overwriteMode: 'none' };
    expect(
      await modifySegment(segment(1), 'add', images([0], 3, 4), options)
    ).toBe(false);
    expect(lastRefusal()).toBe('representation');
    expect(cache.getCacheSize()).toBe(count);
    expect(layerCount()).toBe(1);
    expect(voxels()).toEqual({ 2: [3] });
  });

  it('goes again when the proposal cannot be drawn', async () => {
    openMerged();
    const { DraftProjection } = require('../src/display/draftProjection');
    jest.spyOn(DraftProjection.prototype, 'open').mockImplementationOnce(() => {
      throw new Error('no picture');
    });
    const viewport = pane();
    const edit = () =>
      modifySegment(segment(1), 'add', imageOf([20], 3), {
        preview: true,
        viewport,
      });
    await expect(edit()).rejects.toThrow('no picture');
    expect(layerCount()).toBe(2);
    expect(voxels()).toEqual(MERGED);
    expect(history.canUndo).toBe(false);
  });

  it('goes again when a later segment of a group fails', async () => {
    openScene({ segments: { 1: ['A', 1], 2: ['A', 2], 3: ['A', 3] } });
    imagePixels('A').setAtIndex(0, 1);
    imagePixels('A').setAtIndex(1, 2);
    const viewport = pane();
    const before = voxels();
    const { createAndCacheDerivedImages } = imageLoader;
    let calls = 0;
    jest
      .spyOn(imageLoader, 'createAndCacheDerivedImages')
      .mockImplementation((...args) => {
        if (++calls === 2) throw new Error('no room');
        return createAndCacheDerivedImages(...args);
      });
    const edits = [1, 2].map((index) => ({
      target: segment(index),
      operation: 'add',
      input: imageOf([index + 3]),
    }));
    expect(
      await modifySegments(edits, {
        preview: true,
        overwriteMode: 'none',
        viewport,
      })
    ).toBe(false);
    expect(lastRefusal()).toBe('representation');
    expect(calls).toBe(2);
    expect(layerCount()).toBe(1);
    expect(voxels()).toEqual(before);
    expect(getPreview(viewport)).toBeUndefined();
    expect(history.canUndo).toBe(false);
  });

  it('is no edit for a listener', async () => {
    openMerged();
    const viewport = pane();
    await modifySegment(segment(1), 'add', imageOf([20], 3), {
      preview: true,
      viewport,
    });
    expect(layerCount()).toBe(3);
    expect(changed).not.toHaveBeenCalled();
    expect(cached()).toBe(4 + 3 + 3);
  });
});

describe('Redo and a move of the storage', () => {
  /** The first part overlaps segment 2, and the second one takes it back. */
  const moveAndErase = async () => {
    openScene();
    imagePixels('A').setAtIndex(3, 1);
    imagePixels('A').setAtIndex(4, 1);
    imagePixels('A').setAtIndex(5, 2);
    const target = segment(1);
    const { data } = imageOf([3], 1);
    const edits = [
      { target, operation: 'add', input: images([0], 5, 6) },
      { target, operation: 'set', input: { ...images([0]), data } },
    ];
    expect(await modifySegments(edits, { overwriteMode: 'none' })).toBe(true);
    expect(layerCount()).toBe(2);
    return { 1: [3], 2: [5] };
  };

  it('repeats a step that moves a segment and only takes voxels from it', async () => {
    const after = await moveAndErase();
    for (let round = 0; round < 2; round++)
      expectOneStep({ 1: [3, 4], 2: [5] }, after);
    // An application took the other voxel too, so nothing is left to repeat.
    expect(history.undo()).toBe(true);
    imagePixels('A').setAtIndex(4, 0);
    expect(history.canRedo).toBe(false);
  });

  it('repeats it also when the segment could not move back', async () => {
    await moveAndErase();
    // An application gives segment 2 a voxel that segment 1 had there.
    imagePixels('A').setAtIndex(4, 2);
    for (let round = 0; round < 2; round++) {
      expect(history.undo()).toBe(true);
      expect(voxels()).toEqual({ 1: [3, 4], 2: [4, 5] });
      expect(layerCount()).toBe(2);
      expect(history.redo()).toBe(true);
      expect(voxels()).toEqual({ 1: [3], 2: [4, 5] });
    }
  });

  const add = (index, voxel) =>
    modifySegment(segment(index), 'add', imageOf([voxel]));

  it.each([0, 1, 2])('stays after %i steps', async (left) => {
    openScene();
    const states = [voxels()];
    for (const [index, voxel] of [
      [1, 0],
      [2, 1],
      [1, 2],
    ]) {
      await add(index, voxel);
      states.push(voxels());
    }
    history.undo(3 - left);
    helpers.moveSegmentToPrivateLabelmap(segmentationId, 1);
    helpers.moveSegmentToPrivateLabelmap(segmentationId, 2);
    expect(voxels()).toEqual(states[left]);
    expect(layerCount()).toBeGreaterThan(1);
    expect(history.canRedo).toBe(true);
    for (let n = left + 1; n < 4; n++) {
      expect(history.redo()).toBe(true);
      expect(voxels()).toEqual(states[n]);
    }
    expect(history.canRedo).toBe(false);
    for (let n = 2; n >= 0; n--) {
      expect(history.undo()).toBe(true);
      expect(voxels()).toEqual(states[n]);
    }
    expect(history.canUndo).toBe(false);
    expect(history.redo(3)).toBe(true);
    expect(voxels()).toEqual(states[3]);
  });

  it('ends with the next edit, which knows the new layer', async () => {
    openScene();
    await add(1, 0);
    await add(2, 1);
    history.undo();
    helpers.moveSegmentToPrivateLabelmap(segmentationId, 1);
    await add(1, 5);
    expect(history.canRedo).toBe(false);
    expect(voxels()).toEqual({ 1: [0, 5] });
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual({ 1: [0] });
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual({});
    expect(history.redo(2)).toBe(true);
    expect(voxels()).toEqual({ 1: [0, 5] });
  });
});
