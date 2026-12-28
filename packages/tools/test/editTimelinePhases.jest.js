import { cache, displaySetRegistry, utilities } from '@cornerstonejs/core';
import { context, segmentation } from '../src';
import { setReadOnly } from '../src/stateManagement/records';
import { getLabelmaps } from '../src/stateManagement/segmentation/labelmapModel';
import {
  closeScene,
  history,
  imagePixels,
  layerCount,
  openScene,
  pane,
  segment,
  segmentationId,
  setMode,
  shown,
  strokeOf,
  voxels,
} from './labelmapScene';

afterEach(closeScene);
const { modifySegment, modifySegments, getPreview } = segmentation;
const both = [1, 2];
const state = () => both.map((group) => [voxels(group), shown(group)]);
const add = (index, group, run, options) =>
  modifySegment(segment(index), 'add', strokeOf(...run), {
    dimensionGroupNumber: group,
    ...options,
  });

/** Each action is one step in both directions. */
async function replays(actions) {
  const states = [state()];
  for (const action of actions) {
    expect(await action()).toBe(true);
    states.push(state());
  }
  for (let n = actions.length - 1; n >= 0; n--) {
    expect(history.undo()).toBe(true);
    expect(state()).toEqual(states[n]);
  }
  expect(history.canUndo).toBe(false);
  for (let n = 1; n <= actions.length; n++) {
    expect(history.redo()).toBe(true);
    expect(state()).toEqual(states[n]);
  }
  expect(history.canRedo).toBe(false);
}

describe('two time points', () => {
  it('keep their own proposals through a move of the segment', async () => {
    openScene({ groups: 2 });
    setMode('none');
    const panes = both.map((group) => pane('phase-' + group, group));
    const [first, second] = panes;
    await replays([
      () => add(1, 1, [0, 4]),
      () => add(2, 1, [8, 10], { preview: true }),
      () => add(2, 2, [20, 22], { preview: true }),
      // Segment 2 has to leave the shared layer, in both time points.
      () => add(2, 1, [2, 6]),
      () => getPreview(second).accept(),
      () => getPreview(first).reject(),
    ]);
    expect(layerCount()).toBe(2);
    expect(state()).toEqual([
      [
        { 1: [0, 1, 2, 3], 2: [2, 3, 4, 5] },
        { 1: [0, 1, 2, 3], 2: [2, 3, 4, 5] },
      ],
      [{ 2: [20, 21] }, { 2: [20, 21] }],
    ]);
  });

  it('a moved proposal never reaches a locked segment on the old layer', async () => {
    openScene({ groups: 2 });
    setMode('none');
    const viewport = pane('pane', 2);
    expect(await add(1, 2, [0, 4])).toBe(true);
    expect(await add(2, 2, [8, 10], { preview: true })).toBe(true);
    expect(await add(2, 2, [2, 6])).toBe(true);
    setReadOnly({ segmentationId, segmentIndex: 1 }, true);
    expect(getPreview(viewport).accept()).toBe(true);
    expect(voxels(2)).toEqual({ 1: [0, 1, 2, 3], 2: [2, 3, 4, 5, 8, 9] });
    expect(voxels(1)).toEqual({});
  });

  it.each([
    [1, 2, true],
    [2, 2, false],
  ])(
    'an image of time point %i was replaced under a proposal for %i',
    async (replaced, group, stays) => {
      openScene({ groups: 2 });
      const viewport = pane('pane', group);
      expect(await add(1, group, [1, 3], { preview: true })).toBe(true);
      const image = cache.getImage(`A:${replaced}:0`);
      image.voxelManager = utilities.VoxelManager.createImageVoxelManager({
        width: 4,
        height: 4,
        scalarData: new Uint8Array(16),
        numberOfComponents: 1,
      });
      expect(!!getPreview(viewport)).toBe(stays);
      expect(getPreview(viewport)?.accept() ?? false).toBe(stays);
      expect(imagePixels('A', 0, replaced).getAtIndex(1)).toBe(0);
      expect(history.undo(2)).toBe(stays);
    }
  );
});

it('a proposal ends at once when its time point gets another number', async () => {
  openScene({ slices: 2, groups: 3 });
  const [own] = getLabelmaps(
    segmentation.state.getSegmentation(segmentationId)
  );
  const series = [...own.referencedImageIds];
  // The mask has no image of time point 1, and nobody knows the series yet.
  own.imageIds.splice(0, 2);
  own.referencedImageIds.splice(0, 2);
  await segmentation.helpers.convertStackToVolumeLabelmap({ segmentationId });
  // A second mask has the same volume, and names its images as well.
  segmentation.addSegmentations([
    {
      segmentationId: 'second',
      segments: { 1: {} },
      representation: {
        type: 'Labelmap',
        data: {
          volumeId: own.geometryVolumeId,
          imageIds: [...own.imageIds],
          referencedImageIds: [...own.referencedImageIds],
        },
      },
    },
  ]);
  const viewport = pane('second', 2);
  context.forViewport(viewport).configure({ activeSegmentationId: 'second' });
  const options = { preview: true, viewport, dimensionGroupNumber: 2 };
  const target = segmentation.get('second').segment(1);
  expect(await modifySegment(target, 'add', strokeOf(3, 4), options)).toBe(
    true
  );
  expect(getPreview(viewport)).toBeDefined();
  // The second time point of the mask is the third one of the series.
  displaySetRegistry.add('series', { imageIds: series });
  try {
    expect(getPreview(viewport)).toBeUndefined();
    expect(getPreview(viewport)).toBeUndefined();
  } finally {
    displaySetRegistry.remove('series');
  }
});

describe('a proposal on one image reads the whole list of the mask first', () => {
  // No volume can hold these slices, so the proposal lies on the image itself.
  async function propose() {
    openScene({ slices: 4, gap: true });
    const viewport = pane('pane', undefined, 'source:1:0');
    const stroke = { grid: { imageIds: ['source:1:0'] }, runs: [3, 4] };
    const options = { preview: true, viewport };
    expect(await modifySegment(segment(1), 'add', stroke, options)).toBe(true);
    expect(getPreview(viewport)).toBeDefined();
    const [{ imageIds }] = getLabelmaps(
      segmentation.state.getSegmentation(segmentationId)
    );
    return { viewport, imageIds };
  }
  /** The application answers for one entry of the list itself. */
  function answer(imageIds, index, get) {
    const id = imageIds[index];
    let reads = 0;
    Object.defineProperty(imageIds, index, {
      configurable: true,
      get: () => get(++reads) ?? id,
    });
  }

  it('and ends when an entry of it exchanges the pixels', async () => {
    const { viewport, imageIds } = await propose();
    const [image, other] = [0, 1].map((z) => cache.getImage(`A:1:${z}`));
    // Two questions come before: the place of the proposal, and its time point.
    answer(imageIds, 0, (reads) => {
      if (reads === 3) image.voxelManager = other.voxelManager;
    });
    expect(getPreview(viewport)).toBeUndefined();
    expect(getPreview(viewport)).toBeUndefined();
  });

  it('and fails when an entry of it fails', async () => {
    const { viewport, imageIds } = await propose();
    answer(imageIds, 3, (reads) => {
      if (reads === 2) throw new Error('No image');
    });
    expect(() => getPreview(viewport)).toThrow('No image');
  });
});

describe('grouped targets', () => {
  const organs = {
    layers: { A: undefined, B: undefined },
    segments: { 1: ['A', 1], 2: ['A', 2], 3: ['B', 1] },
  };
  const edits = (...parts) =>
    parts.map(([index, ...run]) => ({
      target: segment(index),
      operation: 'add',
      input: strokeOf(...run),
    }));

  it('are one step each for the result, the correction and the decision', async () => {
    openScene(organs);
    const viewport = pane();
    const options = { viewport, preview: true };
    await replays([
      () => modifySegments(edits([1, 0, 6], [3, 8, 12]), { viewport }),
      () => modifySegments(edits([2, 2, 4], [1, 10, 14]), options),
      // A newer untouched result replaces the whole group.
      () => modifySegments(edits([2, 1, 3], [3, 20, 24]), options),
      () => modifySegment(segment(1), 'add', strokeOf(2, 3), { viewport }),
      () => getPreview(viewport).accept(),
    ]);
    expect(voxels()).toEqual({
      1: [0, 2, 3, 4, 5],
      2: [1],
      3: [8, 9, 10, 11, 20, 21, 22, 23],
    });
  });

  it('come back together or not at all', async () => {
    openScene(organs);
    const viewport = pane();
    expect(
      await modifySegments(edits([1, 0, 6], [3, 8, 12]), { viewport })
    ).toBe(true);
    const stored = voxels();
    const image = cache.getImage('B:1:0');
    const pixels = image.voxelManager;
    image.voxelManager = utilities.VoxelManager.createImageVoxelManager({
      width: 4,
      height: 4,
      scalarData: Uint8Array.from({ length: 16 }, (_, i) =>
        pixels.getAtIndex(i)
      ),
      numberOfComponents: 1,
    });
    // One target lost its image, so the step is gone for both.
    expect(history.canUndo).toBe(false);
    expect(history.undo()).toBe(false);
    expect(voxels()).toEqual(stored);
  });

  it('a failing write during Undo leaves every layer as it was', async () => {
    openScene(organs);
    expect(
      await modifySegments(edits([1, 0, 6], [3, 8, 12]), { viewport: pane() })
    ).toBe(true);
    const before = voxels();
    // Undo starts with the layer that was written last.
    const pixels = imagePixels('A');
    const { setAtIndex } = pixels;
    let writes = 0;
    pixels.setAtIndex = (...args) => {
      if (++writes === 3) throw new Error('write failed');
      return setAtIndex.apply(pixels, args);
    };
    expect(() => history.undo()).toThrow('write failed');
    pixels.setAtIndex = setAtIndex;
    expect(voxels()).toEqual(before);
    expect(history.canUndo).toBe(false);
  });
});
