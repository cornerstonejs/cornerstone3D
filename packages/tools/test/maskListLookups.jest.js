import { cache, displaySetRegistry, metaData } from '@cornerstonejs/core';
import { segmentation } from '../src';
import {
  destinationEntry,
  getEntry,
  segmentationEntry,
} from '../src/stateManagement/records';
import { getLabelmaps } from '../src/stateManagement/segmentation/labelmapModel';
import { intersectedFrames } from '../src/stateManagement/segmentation/labelmapModel/labelmapGrid';
import { planCopy } from '../src/utilities/segmentation/copyVoxels';
import { LabelmapFrame } from '../src/utilities/segmentation/labelmapFrame';
import { planning } from '../src/utilities/segmentation/planLabelmapWrite';
import {
  changed,
  closeScene,
  history,
  imagePixels,
  lastRefusal,
  openScene,
  segment,
  segmentationId,
  voxels,
} from './labelmapScene';

// An edit pairs mask images by their source image, so it looks through the image
// lists of a layer. A 4D mask has thousands of images, and a copy of a segment
// has a frame for each of them. The lists belong to the application, which can
// change them in place at any time, also while an edit reads them.

afterEach(closeScene);
const { copySegment, modifySegment } = segmentation;
const SIZE = 16;
const target = (segmentIndex) => ({ segmentationId, segmentIndex });
const copy = (from, to, options) =>
  copySegment({ from: target(from), to: target(to), ...options });
const mask = () => segmentationEntry(segmentationId).data();
const layerOf = (id) =>
  getLabelmaps(mask()).find(({ labelmapId }) => labelmapId === id);
const source = (group, z) => `source:${group}:${z}`;
const paint = (label, voxel, layer = 'A', group = 1) =>
  imagePixels(layer, Math.floor(voxel / SIZE), group).setAtIndex(
    voxel % SIZE,
    label
  );
/** A plan for a copy of segment 1 into a new one. */
const plan = () =>
  planCopy(getEntry(target(1)), destinationEntry(target(3))).plan;

describe('a copy does the same for each image, however many there are', () => {
  it('to collect the source images of a new layer', () => {
    const work = [2, 12].map((groups) => {
      openScene({ slices: 2, groups });
      for (let group = 1; group <= groups; group++) paint(1, 1, 'A', group);
      const add = jest.spyOn(Set.prototype, 'add');
      const { covers } = plan();
      const count = add.mock.calls.length;
      add.mockRestore();
      expect(covers).toHaveLength(2 * groups);
      closeScene();
      return count;
    });
    expect(work[1]).toBeLessThanOrEqual(6 * work[0]);
  });

  it('and searches each slice for the segment first', () => {
    openScene({ slices: 3 });
    paint(2, 3);
    paint(1, 17);
    paint(2, 18);
    const search = jest.spyOn(Uint8Array.prototype, 'includes');
    expect(copy(1)).toBe(3);
    const slices = search.mock.contexts.filter(({ length }) => length === 16);
    expect(slices.length).toBeGreaterThanOrEqual(3);
    search.mockRestore();
  });
});

describe('a copy', () => {
  it('asks for the source images of each layer that it needs, in the order of the slices', () => {
    // A new segment has its place on the first layer, which lacks two slices.
    openScene({
      slices: 4,
      layers: { C: [2, 1], A: [3, 0, 2, 1] },
      segments: { 1: ['A', 1], 2: ['C', 1] },
    });
    for (const voxel of [1, 17, 33, 49]) paint(1, voxel);
    const { plan } = planCopy(getEntry(target(1)), destinationEntry(target(3)));
    expect([...plan.splits]).toEqual([destinationEntry(target(3))]);
    // Slice 3 comes first and lies on A, and C adds nothing to that.
    expect(plan.covers).toEqual([3, 0, 2, 1].map((z) => source(1, z)));

    // Slice 1 is on C, so its images come before the two that only A has. That
    // C also has the last slice changes nothing.
    paint(0, 49);
    paint(0, 1);
    const layer = layerOf('A');
    layer.imageIds = ['A:1:1', 'A:1:3', 'A:1:0', 'A:1:2'];
    layer.referencedImageIds = [1, 3, 0, 2].map((z) => source(1, z));
    paint(1, 50);
    const next = planCopy(getEntry(target(1)), destinationEntry(target(3)));
    expect(next.plan.covers).toEqual([2, 1, 3, 0].map((z) => source(1, z)));
  });

  it('leaves out what a lock holds in each time point, and one of them misses a slice', () => {
    openScene({
      slices: 3,
      groups: 2,
      layers: { A: undefined, C: undefined },
      segments: { 1: ['A', 1], 2: ['A', 2], 3: ['C', 1] },
    });
    // Time point 2 has no mask image for the middle slice.
    for (const id of ['A', 'C']) {
      const layer = layerOf(id);
      const kept = layer.referencedImageIds.map((ref) => ref !== source(2, 1));
      layer.imageIds = layer.imageIds.filter((_, n) => kept[n]);
      layer.referencedImageIds = layer.referencedImageIds.filter(
        (_, n) => kept[n]
      );
    }
    for (const voxel of [4, 5, 20, 36]) paint(1, voxel);
    for (const voxel of [6, 7, 38]) paint(1, voxel, 'A', 2);
    // Segment 3 overlaps two voxels of segment 1.
    paint(1, 5, 'C');
    paint(1, 7, 'C', 2);
    segment(3).lock();
    history.clear();
    changed.mockClear();
    const before = [voxels(1), voxels(2)];

    expect(copy(1)).toBe(4);
    const after = [
      { ...before[0], 4: [4, 20, 36] },
      { ...before[1], 4: [6, 38] },
    ];
    expect([voxels(1), voxels(2)]).toEqual(after);
    // One event for all time points, with both voxels that stayed out.
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed.mock.calls[0][0].detail).toMatchObject({
      segmentIndex: 4,
      skippedVoxelCount: 2,
    });
    // The layer of the copy has the images of both time points, and the gap.
    const { labelmapId } =
      mask().representationData.Labelmap.segmentBindings[4];
    expect(layerOf(labelmapId).referencedImageIds).toEqual([
      ...[0, 1, 2].map((z) => source(1, z)),
      ...[0, 2].map((z) => source(2, z)),
    ]);
    expect(history.undo()).toBe(true);
    expect([voxels(1), voxels(2)]).toEqual(before);
    expect(history.redo()).toBe(true);
    expect([voxels(1), voxels(2)]).toEqual(after);
  });

  it('finds a segment on the last of several mask images for a slice', () => {
    openScene({
      slices: 2,
      layers: { A: undefined, B: undefined },
      segments: { 1: ['A', 1], 2: ['A', 2] },
    });
    const { labelmaps } = mask().representationData.Labelmap;
    const { A, B } = labelmaps;
    A.imageIds = [...A.imageIds, ...B.imageIds];
    A.referencedImageIds = [...A.referencedImageIds, ...B.referencedImageIds];
    delete labelmaps.B;
    // The first image of slice 0 has no voxel of the segment, and only the
    // first one of slice 1 has any.
    paint(2, 3);
    paint(1, 15, 'B');
    paint(1, 16);
    expect(copy(1)).toBe(3);
    expect(voxels()).toEqual({ 1: [15, 16], 2: [3], 3: [15, 16] });
  });

  it('says that every voxel is locked', () => {
    openScene({ segments: { 1: ['A', 1], 2: ['A', 2] } });
    paint(1, 3);
    segment(1).lock();
    expect(copy(1)).toBe(false);
    expect(lastRefusal()).toBe('locked');
    expect(voxels()).toEqual({ 1: [3] });
  });
});

describe('sees a list that the application changes in place', () => {
  it('in the next copy', () => {
    openScene({ slices: 3, groups: 2 });
    paint(1, 4);
    paint(1, 5, 'A', 2);
    // The first copy looks through every list.
    expect(copy(1)).toBe(3);
    expect(history.undo()).toBe(true);
    // The first images of the two time points change places.
    const { referencedImageIds } = layerOf('A');
    referencedImageIds[0] = source(2, 0);
    referencedImageIds[3] = source(1, 0);
    expect(copy(1, undefined, { dimensionGroupNumber: 2 })).toBe(3);
    // The scene names a mask image by its source image.
    expect(voxels(2)).toEqual({ 1: [4], 3: [4] });
    expect(voxels(1)).toEqual({ 1: [5] });
  });

  it('in a copy of a time point that the mask gets there', () => {
    openScene({ slices: 1, groups: 3 });
    const imageIds = [1, 2, 3].map((group) => source(group, 0));
    displaySetRegistry.add('series', { imageIds });
    try {
      const layer = layerOf('A');
      layer.imageIds.pop();
      layer.referencedImageIds.pop();
      paint(1, 4);
      paint(1, 5, 'A', 2);
      expect(copy(1)).toBe(3);
      expect(history.undo()).toBe(true);
      const third = () => copy(1, undefined, { dimensionGroupNumber: 3 });
      expect(third).toThrow('Unknown dimension group');
      // The image of time point 2 belongs to time point 3 from now on.
      layer.referencedImageIds[1] = source(3, 0);
      expect(third()).toBe(3);
      expect(voxels(3)).toEqual({ 1: [5], 3: [5] });
      expect(voxels(1)).toEqual({ 1: [4] });
    } finally {
      displaySetRegistry.remove('series');
    }
  });

  it('between two steps of a plan', () => {
    openScene({ slices: 3 });
    paint(1, 4);
    // Segment 2 wants a voxel that segment 1 keeps, so it needs another layer.
    const groups = [0, 1, 2].map((z) => {
      const imageId = `A:1:${z}`;
      const { voxelManager } = cache.getImage(imageId);
      return {
        frame: new LabelmapFrame(mask(), 'A', voxelManager, { imageId }),
        edits: [
          {
            target: getEntry(target(2)),
            policy: 'none',
            marks: { visit: (_slice, { paint: mark }) => mark(4) },
          },
        ],
      };
    });
    const steps = planning(groups);
    // The first pass ends at the overlap, and the second one starts again.
    expect(steps.next().done).toBe(false);
    layerOf('A').referencedImageIds[2] = 'source:1:9';
    let step;
    do step = steps.next();
    while (!step.done);
    expect(step.value.splits.size).toBe(1);
    expect(step.value.covers).toEqual([
      source(1, 0),
      source(1, 1),
      'source:1:9',
    ]);
  });

  it('while a copy reads it for the last time', () => {
    openScene({ slices: 3 });
    for (const voxel of [4, 20, 36]) paint(1, voxel);
    const { referencedImageIds } = layerOf('A');
    let reads = 0;
    let last = Infinity;
    Object.defineProperty(referencedImageIds, 1, {
      get: () => (++reads < last ? source(1, 1) : 'source:1:9'),
    });
    // The first plan also numbers the time points.
    plan();
    reads = 0;
    expect(plan().covers).toEqual([0, 1, 2].map((z) => source(1, z)));
    [last, reads] = [reads, 0];
    // Each image of the copy asks for the whole list, so the new entry comes in
    // addition.
    expect(plan().covers).toEqual([
      ...[0, 1, 2].map((z) => source(1, z)),
      'source:1:9',
    ]);
  });

  describe('or registers the series while an edit reads it', () => {
    /** The mask has no image of time point 1, so it numbers the others itself
     * until somebody knows the series. */
    const open = (scene) => {
      openScene({ groups: 3, ...scene });
      const { imageIds, referencedImageIds } = layerOf('A');
      const all = [...referencedImageIds];
      for (const list of [imageIds, referencedImageIds])
        list.splice(0, scene.slices);
      return () => displaySetRegistry.add('later', { imageIds: all });
    };
    afterEach(() => displaySetRegistry.remove('later'));

    it.each([{ slices: 2 }, { slices: 4, gap: true }])(
      'to find the images that an edit names, in %j',
      async (scene) => {
        const register = open(scene);
        const imageIds = [source(2, 0), source(2, 1)];
        let known = false;
        Object.defineProperty(imageIds, 1, {
          get() {
            if (!known) register();
            known = true;
            return source(2, 1);
          },
        });
        const data = new Uint8Array(2 * SIZE);
        data[3] = data[SIZE + 3] = 1;
        // The images belong to time point 2 now, and the edit wants number 1.
        await expect(
          modifySegment(
            segment(1),
            'add',
            { grid: { imageIds }, data },
            { dimensionGroupNumber: 1 }
          )
        ).rejects.toThrow(RangeError);
        expect([2, 3].map((group) => voxels(group))).toEqual([{}, {}]);
        expect(changed).not.toHaveBeenCalled();
        expect(history.canUndo).toBe(false);
      }
    );

    it('to find the images that a sphere reaches', () => {
      const register = open({ slices: 4, gap: true });
      let known = false;
      const provider = (type, imageId) => {
        if (type !== 'imagePlaneModule' || imageId !== 'A:2:0') return;
        if (!known) register();
        known = true;
      };
      metaData.addProvider(provider, 200000);
      try {
        expect(
          intersectedFrames(layerOf('A'), 'A:2:0', [[0, 0, 0]], 100)
        ).toEqual([]);
      } finally {
        metaData.removeProvider(provider);
      }
    });
  });
});
