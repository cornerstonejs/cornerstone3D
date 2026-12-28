import {
  cache,
  eventTarget,
  imageLoader,
  utilities,
} from '@cornerstonejs/core';
import { segmentation } from '../src';
import { Events } from '../src/enums';
import { moveSegmentToPrivateLabelmap } from '../src/stateManagement/segmentation/helpers/moveSegmentToPrivateLabelmap';
import {
  getLabelmaps,
  getOrCreateDynamicLabelmapVolume,
  getOrCreateLabelmapVolume,
} from '../src/stateManagement/segmentation/labelmapModel';
import { mergedImageIds } from '../src/stateManagement/segmentation/labelmapModel/mergedLabelmap';
import { removeSegment } from '../src/stateManagement/segmentation/removeSegment';
import { defaultSegmentationStateManager as masks } from '../src/stateManagement/segmentation/SegmentationStateManager';
import { triggerSegmentationDataModified } from '../src/stateManagement/segmentation/triggerSegmentationEvents';
import getOrCreateSegmentationVolume from '../src/utilities/segmentation/getOrCreateSegmentationVolume';
import {
  closeScene,
  grid,
  history,
  imageOf,
  imagePixels,
  openScene,
  pane,
  segment,
  segmentationId,
  voxels,
} from './labelmapScene';

// A layer with two mask images for slice 1 and one for each other slice. The
// volume of such a layer shows both images, and never a copy of them.

afterEach(closeScene);
const { modifySegment, modifySegments, getPreview } = segmentation;
const SLICES = 3;
const SIZE = 16;
const layers = () => getLabelmaps(masks.getSegmentation(segmentationId));
const add = (index, runs, options) =>
  modifySegment(segment(index), 'add', { grid: grid(SLICES), runs }, options);

/** `A` has the images of `A` and `B`. `C` is another layer. */
function openMerged({ covered = [1], groups = 1 } = {}) {
  openScene({
    slices: SLICES,
    groups,
    layers: { A: undefined, B: covered, C: undefined },
    segments: { 1: ['A', 1], 2: ['A', 2], 3: ['C', 1] },
  });
  const { labelmaps } =
    masks.getSegmentation(segmentationId).representationData.Labelmap;
  const { A, B } = labelmaps;
  A.imageIds = [...A.imageIds, ...B.imageIds];
  A.referencedImageIds = [...A.referencedImageIds, ...B.referencedImageIds];
  delete labelmaps.B;
  return A;
}

/** The voxels of a volume by label, as `slice * 16 + offset`. */
function read(volume, size = SLICES * SIZE) {
  const result = {};
  for (let i = 0; i < size; i++) {
    const label = volume.voxelManager.getAtIndex(i);
    if (label) (result[label] ??= []).push(i);
  }
  return result;
}
const drawn = (layer = layers()[0]) => read(getOrCreateLabelmapVolume(layer));

describe('the volume of a layer with several mask images for a slice', () => {
  it('shares the mask image of every slice that has one', () => {
    const layer = openMerged();
    const { imageIds, dimensions } = getOrCreateLabelmapVolume(layer);
    expect(dimensions).toEqual([4, 4, SLICES]);
    expect([imageIds[0], imageIds[2]]).toEqual(['A:1:0', 'A:1:2']);
    expect(mergedImageIds(layer)).toEqual([imageIds[1]]);
  });

  it.each([
    ['one image', 'A', 2],
    ['the first of two images', 'A', 1],
    ['the last of two images', 'B', 1],
  ])('shows a direct write to a slice with %s', (_, image, slice) => {
    const layer = openMerged();
    const volume = getOrCreateLabelmapVolume(layer);
    const seen = [];
    const listener = () => seen.push(read(volume));
    // An application can listen before the tools do.
    eventTarget.addEventListener(Events.SEGMENTATION_DATA_MODIFIED, listener);
    imagePixels(image, slice).setAtIndex(5, 1);
    triggerSegmentationDataModified(segmentationId, [slice], 1);
    eventTarget.removeEventListener(
      Events.SEGMENTATION_DATA_MODIFIED,
      listener
    );
    expect(seen).toEqual([{ 1: [slice * SIZE + 5] }]);
    expect(getOrCreateLabelmapVolume(layer)).toBe(volume);
  });

  it('shows the later image where two images have a label', () => {
    const layer = openMerged();
    imagePixels('A', 1).setAtIndex(3, 1);
    imagePixels('A', 1).setAtIndex(5, 1);
    imagePixels('B', 1).setAtIndex(3, 2);
    imagePixels('B', 1).setAtIndex(4, 2);
    const volume = getOrCreateLabelmapVolume(layer);
    expect(read(volume)).toEqual({ 1: [21], 2: [19, 20] });
    // The bulk read of a texture upload and of a worker.
    const slice = volume.voxelManager.getSliceData({
      sliceIndex: 1,
      slicePlane: 2,
    });
    expect([slice[3], slice[4], slice[5], slice[6]]).toEqual([2, 2, 1, 0]);
    expect(
      Array.from(volume.voxelManager.getCompleteScalarDataArray())
    ).toEqual(
      Array.from({ length: SLICES * SIZE }, (_, i) =>
        volume.voxelManager.getAtIndex(i)
      )
    );
    imagePixels('B', 1).setAtIndex(3, 0);
    expect(read(volume)).toEqual({ 1: [19, 21], 2: [20] });
  });

  it.each([[true], [false]])(
    'keeps labels above 255 (volume before: %s)',
    (before) => {
      const layer = openMerged();
      if (before) getOrCreateLabelmapVolume(layer);
      const wide = cache.getImage('B:1:1');
      wide.voxelManager = utilities.VoxelManager.createImageVoxelManager({
        width: 4,
        height: 4,
        scalarData: new Uint16Array(SIZE),
        numberOfComponents: 1,
      });
      wide.voxelManager.setAtIndex(2, 300);
      const { voxelManager } = getOrCreateLabelmapVolume(layer);
      expect(voxelManager.getAtIndex(SIZE + 2)).toBe(300);
      expect(
        voxelManager.getSliceData({ sliceIndex: 1, slicePlane: 2 })[2]
      ).toBe(300);
    }
  );

  it('reads an image that an application put in the place of another', () => {
    const layer = openMerged();
    const volume = getOrCreateLabelmapVolume(layer);
    const pixels = (data) =>
      utilities.VoxelManager.createImageVoxelManager({
        width: 4,
        height: 4,
        scalarData: new Uint8Array(SIZE).fill(data),
        numberOfComponents: 1,
      });
    // New pixels in the same image.
    cache.getImage('B:1:1').voxelManager = pixels(1);
    expect(read(volume)[1]).toHaveLength(SIZE);
    // Another image under the same id.
    const image = { ...cache.getImage('B:1:1'), voxelManager: pixels(2) };
    cache.removeImageLoadObject('B:1:1', { force: true });
    cache.putImageSync('B:1:1', image);
    expect(read(volume)[2]).toHaveLength(SIZE);
  });

  it('never loses a write to the volume itself', () => {
    const layer = openMerged();
    imagePixels('A', 1).setAtIndex(1, 1);
    imagePixels('B', 1).setAtIndex(1, 2);
    const { voxelManager } = getOrCreateLabelmapVolume(layer);
    const images = () =>
      ['A', 'B'].map((image) => imagePixels(image, 1).getAtIndex(1));
    const write = (label) => {
      voxelManager.setAtIndex(SIZE + 1, label);
      expect(voxelManager.getAtIndex(SIZE + 1)).toBe(label);
      return images();
    };
    expect(write(1)).toEqual([1, 0]);
    expect(write(3)).toEqual([3, 0]);
    imagePixels('B', 1).setAtIndex(1, 2);
    expect(write(4)).toEqual([3, 4]);
    expect(write(0)).toEqual([0, 0]);
    expect(write(5)).toEqual([5, 0]);
    voxelManager.setAtIndex(2 * SIZE + 7, 2);
    expect(imagePixels('A', 2).getAtIndex(7)).toBe(2);
  });
});

describe('an edit of a layer with several mask images for a slice', () => {
  it('shows in the volume through undo and redo', async () => {
    const layer = openMerged();
    const volume = getOrCreateLabelmapVolume(layer);
    const states = [drawn()];
    const actions = [
      () => add(1, [0, 4, 40, 42]),
      () => add(2, [2, 6]),
      () => modifySegment(segment(1), 'remove', imageOf([0, 41], SLICES)),
    ];
    expect(await actions[0]()).toBe(true);
    states.push(drawn());
    expect(await actions[1]()).toBe(true);
    states.push(drawn());
    // The last one looks at every slice, also at the one with two images.
    expect(await actions[2]()).toBe(true);
    states.push(drawn());
    expect(states).toEqual([
      {},
      { 1: [0, 1, 2, 3, 40, 41] },
      { 1: [0, 1, 40, 41], 2: [2, 3, 4, 5] },
      { 1: [1, 40], 2: [2, 3, 4, 5] },
    ]);
    expect(drawn()).toEqual(voxels());
    expect(getOrCreateLabelmapVolume(layer)).toBe(volume);
    for (const n of [2, 1, 0]) {
      expect(history.undo()).toBe(true);
      expect(drawn()).toEqual(states[n]);
    }
    for (const n of [1, 2, 3]) {
      expect(history.redo()).toBe(true);
      expect(drawn()).toEqual(states[n]);
    }
    // None of them had to choose an image, so nothing moved.
    expect(layers()).toHaveLength(2);
  });

  it.each([[true], [false]])(
    'gets a layer of its own where two images could take it (volume drawn before: %s)',
    async (before) => {
      const layer = openMerged();
      imagePixels('B', 1).setAtIndex(1, 2);
      imagePixels('B', 1).setAtIndex(2, 1);
      if (before) getOrCreateLabelmapVolume(layer);
      const stored = { 1: [18], 2: [17] };
      expect(await add(1, [20, 22])).toBe(true);
      const edited = { 1: [18, 20, 21], 2: [17] };
      expect(voxels()).toEqual(edited);
      expect(drawn()).toEqual({ 2: [17] });
      expect(drawn(layers().at(-1))).toEqual({ 1: [18, 20, 21] });
      expect(history.undo()).toBe(true);
      expect(voxels()).toEqual(stored);
      expect(drawn()).toEqual(stored);
      expect(imagePixels('B', 1).getAtIndex(2)).toBe(1);
      expect(layers()).toHaveLength(2);
      expect(history.canUndo).toBe(false);
      expect(history.redo()).toBe(true);
      expect(voxels()).toEqual(edited);
    }
  );

  it('takes voxels from both images for a segment on another layer', async () => {
    openMerged();
    imagePixels('A', 1).setAtIndex(0, 1);
    imagePixels('B', 1).setAtIndex(1, 2);
    imagePixels('A', 0).setAtIndex(0, 1);
    const before = drawn();
    expect(await add(3, [0, 2, 16, 18])).toBe(true);
    expect(drawn()).toEqual({});
    expect(voxels()).toEqual({ 3: [0, 1, 16, 17] });
    expect(history.undo()).toBe(true);
    expect(drawn()).toEqual(before);
    expect(history.redo()).toBe(true);
    expect(drawn()).toEqual({});
  });

  it('previews that on the slice of the image', async () => {
    openMerged();
    imagePixels('B', 1).setAtIndex(0, 2);
    imagePixels('A', 0).setAtIndex(0, 1);
    const viewport = pane();
    const volume = getOrCreateLabelmapVolume(layers()[0]);
    const render = (z) =>
      utilities.VoxelManager.forRender(volume.voxelManager).getAtIndex(
        z * SIZE
      );
    const image = (z) =>
      utilities.VoxelManager.forRender(
        cache.getImage(volume.imageIds[z]).voxelManager
      ).getAtIndex(0);
    expect(await add(3, [SIZE, SIZE + 1], { viewport, preview: true })).toBe(
      true
    );
    // Only slice 1 has a proposal. Slice 0 keeps its label on every sampler.
    expect([render(0), image(0)]).toEqual([1, 1]);
    expect(getPreview(viewport).accept()).toBe(true);
    expect(drawn()).toEqual({ 1: [0] });
    expect(voxels()).toEqual({ 1: [0], 3: [SIZE] });
  });

  it('groups with an edit of another layer', async () => {
    openMerged();
    getOrCreateLabelmapVolume(layers()[0]);
    const part = (index, runs) => ({
      target: segment(index),
      operation: 'add',
      input: { grid: grid(SLICES), runs },
    });
    expect(await modifySegments([part(1, [0, 2]), part(3, [4, 6])])).toBe(true);
    expect(voxels()).toEqual({ 1: [0, 1], 3: [4, 5] });
    expect(await modifySegments([part(3, [8, 9]), part(1, [17, 18])])).toBe(
      true
    );
    expect(voxels()).toEqual({ 1: [0, 1, 17], 3: [4, 5, 8] });
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual({ 1: [0, 1], 3: [4, 5] });
    expect(history.undo()).toBe(true);
    expect(drawn()).toEqual({});
    expect(history.canUndo).toBe(false);
  });
});

describe('the volume and the images of a merged layer', () => {
  const merged = () => layers().map(mergedImageIds);
  const cached = (ids) => ids.filter((id) => cache.getImage(id));

  it('follow a layer move through undo and redo', () => {
    const layer = openMerged();
    imagePixels('A', 1).setAtIndex(0, 1);
    imagePixels('B', 1).setAtIndex(1, 2);
    imagePixels('A', 0).setAtIndex(0, 2);
    const before = drawn();
    // The move has no step of its own. It belongs to the latest one.
    expect(segmentation.helpers.clearSegmentValue(segmentationId, 1)).toBe(
      true
    );
    moveSegmentToPrivateLabelmap(segmentationId, 2);
    const isolated = layers().find(
      ({ labelmapId }) => !'AC'.includes(labelmapId)
    );
    const after = () => [drawn(layer), drawn(isolated)];
    expect(after()).toEqual([{}, { 1: [0, 17] }]);
    // The new layer has one image for each slice, so every edit has one place.
    expect(isolated.imageIds).toHaveLength(SLICES);
    expect(mergedImageIds(isolated)).toEqual([]);
    for (let n = 0; n < 2; n++) {
      expect(history.undo()).toBe(true);
      expect(layers()).not.toContain(isolated);
      expect(drawn(layer)).toEqual(before);
      expect(cache.getVolume(isolated.geometryVolumeId)).toBeUndefined();
      expect(history.redo()).toBe(true);
      expect(after()).toEqual([{}, { 1: [0, 17] }]);
    }
  });

  it('show a deleted segment again after undo', () => {
    openMerged();
    imagePixels('A', 1).setAtIndex(0, 1);
    imagePixels('B', 1).setAtIndex(1, 2);
    const before = drawn();
    removeSegment(segmentationId, 2);
    expect(drawn()).toEqual({ 1: [16] });
    expect(history.undo()).toBe(true);
    expect(drawn()).toEqual(before);
  });

  it('are replaced when the layer gets or loses an image', () => {
    const layer = openMerged();
    imagePixels('B', 1).setAtIndex(1, 2);
    const first = getOrCreateLabelmapVolume(layer);
    const old = mergedImageIds(layer);
    // The same lists in new arrays change nothing.
    layer.imageIds = [...layer.imageIds];
    expect(getOrCreateLabelmapVolume(layer)).toBe(first);

    layer.imageIds.push('C:1:2');
    layer.referencedImageIds = [...layer.referencedImageIds, 'source:1:2'];
    imagePixels('C', 2).setAtIndex(4, 1);
    const second = getOrCreateLabelmapVolume(layer);
    expect(second).not.toBe(first);
    expect(read(second)).toEqual({ 1: [36], 2: [17] });
    expect(cache.getVolume(first.volumeId)).toBeUndefined();
    expect(cached(old)).toEqual([]);

    layer.imageIds = layer.imageIds.filter((id) => id[0] === 'A');
    layer.referencedImageIds = layer.referencedImageIds.slice(0, SLICES);
    expect(getOrCreateLabelmapVolume(layer).imageIds).toEqual(layer.imageIds);
    expect(drawn(layer)).toEqual({});
    expect(cached(merged().flat())).toEqual([]);
    // The images themselves belong to the application.
    expect(cached(['B:1:1', 'C:1:2'])).toHaveLength(2);
  });

  it('leave the images of the application, also one that was swapped', () => {
    const layer = openMerged();
    const first = getOrCreateLabelmapVolume(layer);
    imagePixels('C', 2).setAtIndex(4, 1);
    // In place, and with the same source image.
    layer.imageIds[2] = 'C:1:2';
    expect(drawn(layer)).toEqual({ 1: [36] });
    expect(getOrCreateLabelmapVolume(layer)).not.toBe(first);
    // An image that only this layer knew.
    imageLoader.createAndCacheLocalImage('B:1:2', {
      dimensions: [4, 4],
      spacing: [1, 1],
      origin: [0, 0, 2],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      frameOfReferenceUID: 'frame',
      referencedImageId: 'source:1:2',
      scalarData: new Uint8Array(SIZE).fill(2),
    });
    layer.imageIds[2] = 'B:1:2';
    expect(drawn(layer)[2]).toHaveLength(SIZE);
    layer.imageIds[2] = 'A:1:2';
    expect(drawn(layer)).toEqual({});
    expect(cached(['A:1:2', 'B:1:2', 'C:1:2'])).toHaveLength(3);
  });

  it('come back after the cache dropped every volume', () => {
    const layer = openMerged();
    imagePixels('B', 1).setAtIndex(1, 2);
    getOrCreateLabelmapVolume(layer);
    const evictable = () =>
      mergedImageIds(layer).map(cache.isImageEvictable, cache);
    expect(evictable()).toEqual([false]);
    cache.purgeVolumeCache();
    expect(evictable()).toEqual([true]);
    expect(drawn(layer)).toEqual({ 2: [17] });
  });

  it('go with the segmentation', () => {
    const layer = openMerged();
    const { volumeId } = getOrCreateLabelmapVolume(layer);
    const ids = mergedImageIds(layer);
    expect(cached(ids)).toHaveLength(1);
    segmentation.removeSegmentation(segmentationId);
    expect(cache.getVolume(volumeId)).toBeUndefined();
    expect(cached(ids)).toEqual([]);
    expect(cached(layer.imageIds)).toHaveLength(SLICES + 1);
  });

  it('wait for the mask images that are not cached yet', () => {
    const layer = openMerged();
    const [a, b] = ['A:1:1', 'B:1:1'].map((id) => {
      const image = cache.getImage(id);
      cache.removeImageLoadObject(id);
      return image;
    });
    expect(getOrCreateLabelmapVolume(layer)).toBeUndefined();
    cache.putImageSync('A:1:1', a);
    expect(drawn(layer)).toEqual({});
    b.voxelManager.setAtIndex(1, 2);
    cache.putImageSync('B:1:1', b);
    expect(drawn(layer)).toEqual({ 2: [17] });
  });

  it('wait for an image that alone knows its source', () => {
    const layer = openMerged();
    delete layer.referencedImageIds;
    imagePixels('B', 1).setAtIndex(1, 2);
    const image = cache.getImage('B:1:1');
    cache.removeImageLoadObject('B:1:1');
    expect(getOrCreateLabelmapVolume(layer)).toBeUndefined();
    cache.putImageSync('B:1:1', image);
    expect(getOrCreateLabelmapVolume(layer).dimensions).toEqual([4, 4, SLICES]);
    expect(drawn(layer)).toEqual({ 2: [17] });
  });
});

it('gives the same volume to a caller before and after a pane drew the mask', () => {
  const layer = openMerged();
  const volume = getOrCreateSegmentationVolume(segmentationId, 1);
  expect(volume).toBeDefined();
  expect(getOrCreateLabelmapVolume(layer)).toBe(volume);
  expect(getOrCreateSegmentationVolume(segmentationId, 1)).toBe(volume);
});

it('has one volume for each phase of a 4D mask', () => {
  const layer = openMerged({ groups: 2 });
  imagePixels('A', 1, 1).setAtIndex(0, 1);
  imagePixels('B', 1, 2).setAtIndex(1, 2);
  // A caller gets it before a pane, as for a mask that is not 4D.
  const volume = getOrCreateSegmentationVolume(segmentationId, 1);
  expect(getOrCreateLabelmapVolume(layer)).toBe(volume);
  expect(volume.dimensions).toEqual([4, 4, SLICES]);
  expect(volume.numDimensionGroups).toBe(2);
  expect(read(volume)).toEqual({ 1: [16] });
  volume.dimensionGroupNumber = 2;
  expect(read(volume)).toEqual({ 2: [17] });
  imagePixels('A', 1, 2).setAtIndex(2, 1);
  expect(read(volume)).toEqual({ 1: [18], 2: [17] });
  // Statistics and edits read each image, not the merged label.
  const mask = masks.getSegmentation(segmentationId);
  expect(getOrCreateDynamicLabelmapVolume(mask, layer)).toBeUndefined();
});
