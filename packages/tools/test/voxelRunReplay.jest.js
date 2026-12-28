import { cache } from '@cornerstonejs/core';
import { VoxelRuns } from '../src/utilities/segmentation/voxelRuns';
import { volume } from './labelmapEditSetup';

const size = [48, 11, 4];
const count = size[0] * size[1] * size[2];

function managers(volume) {
  return [
    volume.voxelManager,
    ...volume.imageIds.map((id) => cache.getImage(id).voxelManager),
  ];
}

function dirty(volume) {
  return managers(volume).map((manager) => ({
    slices: manager.getArrayOfModifiedSlices(),
    bounds: manager.getBoundsIJK(),
  }));
}

test.each([
  [4, 42],
  [33, 72],
  [149, 801],
  [44, count],
  [0, count],
])(
  'bulk edit [%i,%i) preserves frame and volume bounds and both replay directions',
  (start, end) => {
    const a = new Uint8Array(count);
    const b = new Uint8Array(count);
    const mask = volume('bulk', a, size);
    const reference = volume('scalar', b, size);
    const delta = new VoxelRuns(mask.voxelManager);
    for (let i = start; i < end; i++) delta.add(i, 0, 7);
    for (const [undo, first] of [
      [false, true],
      [true, false],
      [false, false],
    ]) {
      for (const manager of [...managers(mask), ...managers(reference)]) {
        manager.clearBounds();
        manager.resetModifiedSlices();
      }
      expect(delta.apply(undo, first)).toBe(true);
      for (let i = start; i < end; i++)
        reference.voxelManager.setAtIndex(i, undo ? 0 : 7);
      expect(a).toEqual(b);
      expect(dirty(mask)).toEqual(dirty(reference));
    }
  }
);

test('leaves later edits out of all replays, including a return to the original value', () => {
  const a = new Uint8Array(count);
  const mask = volume('bulk', a, size);
  const delta = new VoxelRuns(mask.voxelManager);
  for (let i = 0; i < a.length; i++) delta.add(i, 0, 7);
  delta.apply(false, true);
  a[603] = 9;
  const conflict = jest.fn();
  expect(delta.apply(true, false, conflict)).toBe(true);
  expect(conflict).toHaveBeenCalledTimes(1);
  expect(conflict).toHaveBeenCalledWith(603);
  expect(a[603]).toBe(9);
  a[603] = 0;
  delta.apply(false);
  expect(a[603]).toBe(0);
  a[603] = 7;
  delta.apply(true);
  expect(a[603]).toBe(7);
  a[603] = 0;
  expect(a.every((v) => v === 0)).toBe(true);
});

test('uses individual writes for an expanded or scaled frame', () => {
  const a = new Uint8Array(count);
  const pixels = volume('sparse', a, size).voxelManager;
  pixels._getWritableSlice = () => undefined;
  const set = jest.spyOn(pixels, 'setAtIndex');
  const delta = new VoxelRuns(pixels);
  for (let i = 0; i < 150; i++) delta.add(i, 0, 1);
  delta.apply(false, true);
  expect(set).toHaveBeenCalledTimes(150);
  set.mockRestore();
});
