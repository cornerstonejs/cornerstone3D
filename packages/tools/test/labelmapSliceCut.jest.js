import { cache, utilities } from '@cornerstonejs/core';
import { segmentation } from '../src';
import { getOrCreateLabelmapVolume } from '../src/stateManagement/segmentation/labelmapModel';
import { createSliceImageData } from '../src/tools/displayTools/Labelmap/volumeLabelmapSliceData';
import { openBrushScene, SIZE } from './brushScene';

// The slice of a mask volume that a pane draws, with strokes over it. It is
// read in bulk, so it is compared with a read of each voxel.

const { forRender } = utilities.VoxelManager;
const SLICES = 5;
const AXES = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];
const VIEWS = AXES.flatMap((viewPlaneNormal, axis) =>
  AXES.filter((_, up) => up !== axis).map((viewUp) => ({
    viewPlaneNormal,
    viewUp,
  }))
);

let scene;
let volume;
beforeEach(async () => {
  scene = await openBrushScene({ slices: SLICES });
  const { labelmaps } = segmentation.state.getSegmentation(scene.key)
    .representationData.Labelmap;
  volume = getOrCreateLabelmapVolume(Object.values(labelmaps)[0]);
});
afterEach(() => {
  jest.restoreAllMocks();
  scene.close();
});

const line = [
  [4, 8],
  [11, 8],
];

/** Every slice in every direction, turned by a quarter too. */
function cuts() {
  return VIEWS.flatMap((view) => {
    const axis = view.viewPlaneNormal.indexOf(1);
    return Array.from({ length: volume.dimensions[axis] }, (_, slice) => {
      const index = volume.dimensions.map((length) => length >> 1);
      index[axis] = slice;
      const focalPoint = utilities.transformIndexToWorld(
        volume.imageData,
        index
      );
      const { imageData, state } = createSliceImageData(
        volume,
        scene.viewport,
        { ...view, focalPoint }
      );
      return { state, data: imageData.getPointData().getScalars().getData() };
    });
  });
}

function expectEveryVoxel() {
  const pixels = forRender(volume.voxelManager);
  const labels = new Set();
  for (const { state, data } of cuts()) {
    const width = volume.dimensions[state.xAxis];
    const expected = Array.from(data, (_, at) => {
      const index = [0, 0, 0];
      index[state.sliceAxis] = state.sliceIndex;
      index[state.xAxis] = at % width;
      index[state.yAxis] = Math.floor(at / width);
      return Number(pixels.getAtIJK(...index));
    });
    expect(Array.from(data)).toEqual(expected);
    data.forEach((label) => labels.add(label));
  }
  return [...labels].sort((a, b) => a - b);
}

it('a cut shows stored voxels, waiting strokes and the one in progress', () => {
  scene.select(2);
  scene.stroke('sphere', line);
  expect(expectEveryVoxel()).toEqual([0, 2]);
  scene.select(3);
  scene.stroke('previewPaint', [
    [8, 3],
    [8, 12],
  ]);
  expect(expectEveryVoxel()).toHaveLength(3);
  scene.select(1);
  scene.press('paint', [6, 6]).move([6, 11]);
  expect(expectEveryVoxel()).toHaveLength(4);
});

it('a slice without an image is empty', () => {
  scene.select(2);
  scene.stroke('sphere', line);
  cache.removeImageLoadObject(volume.imageIds[1], { force: true });
  volume.voxelManager.invalidateCache?.();
  expect(expectEveryVoxel()).toEqual([0, 2]);
});

it('a cut along the images copies the slice, and one across them reads only its row of each', () => {
  scene.select(1);
  scene.press('paint', [6, 6]).move([6, 11]);
  const pixels = forRender(volume.voxelManager);
  expect(pixels).not.toBe(volume.voxelManager);
  const each = jest.spyOn(pixels, 'getAtIJK');
  const slice = jest.spyOn(pixels, '_getSliceView');
  const reader = jest.spyOn(pixels, '_getSliceReader');
  cuts();
  // A read through the volume for each voxel made a drag drop frames.
  expect(each).not.toHaveBeenCalled();
  // Both views along the images, and the four across them.
  expect(slice).toHaveBeenCalledTimes(2 * SLICES);
  expect(reader.mock.calls.length).toBeGreaterThanOrEqual(4 * SIZE * SLICES);
});

it('a slice without marks is the stored one, and not a copy', () => {
  scene.select(1);
  scene.press('paint', [6, 6]).move([6, 11]);
  const pixels = forRender(volume.voxelManager);
  const stored = (k) => volume.voxelManager._getWritableSlice(k);
  // The pane shows the first image.
  expect(pixels._getSliceView(0)).not.toEqual(stored(0));
  for (let k = 1; k < SLICES; k++)
    expect(pixels._getSliceView(k)).toBe(stored(k));
});
