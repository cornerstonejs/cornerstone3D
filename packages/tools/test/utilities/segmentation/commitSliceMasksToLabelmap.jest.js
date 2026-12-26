import { setReadOnly } from '../../../src/stateManagement/records';
import {
  floodMask,
  commitRegion,
} from '../../../src/utilities/segmentation/floodMask';
import { volumeEdit } from '../../../src/utilities/segmentation/labelmapWrite';
import { display } from '../../../src/display';
import {
  setup,
  segmentationId,
  history,
  target,
  sibling,
} from '../../labelmapEditSetup';

function fill(points) {
  const slice = new Uint8Array(8);
  for (const point of points) slice[point] = 1;
  return floodMask([4, 2, 1], {
    sliceMasks: new Map([[0, slice]]),
    bbox: null,
  });
}

it('isolates region cleanup and accepts a real segment 255 in one step', () => {
  const pixels = new Uint8Array(8);
  setup(pixels);
  const mask = fill([1, 2]);
  mask.pixels.setAtIndex(1, 0);
  mask.pixels.setAtIndex(3, 1);
  expect(pixels.every((value) => !value)).toBe(true);
  const edit = volumeEdit({ segmentationId, segmentIndex: 255 });
  expect(commitRegion(edit, mask.indices())).toEqual(new Set([2, 3]));
  expect([...pixels]).toEqual([0, 0, 255, 255, 0, 0, 0, 0]);
  expect(history.undo()).toBe(true);
  expect(pixels.every((value) => !value)).toBe(true);
  expect(history.canUndo).toBe(false);
});

it('restores the actual label of every overwritten segment in one step', () => {
  const pixels = new Uint8Array([0, 2, 0, 0, 0, 0, 0, 0]);
  setup(pixels);
  const edit = volumeEdit({ segmentationId, segmentIndex: 255 });
  commitRegion(edit, fill([1, 2, 3]).indices());
  expect([...pixels]).toEqual([0, 255, 255, 255, 0, 0, 0, 0]);
  expect(history.undo()).toBe(true);
  expect([...pixels]).toEqual([0, 2, 0, 0, 0, 0, 0, 0]);
  expect(history.canUndo).toBe(false);
});

it('keeps original pixels and protected neighbors intact through a shrink and undo', () => {
  const values = new Uint8Array([255, 1, 0, 0, 2, 0, 0, 0]);
  setup(values);
  setReadOnly(sibling, true);
  setReadOnly({ segmentationId, segmentIndex: 255 }, true);
  const edit = () => volumeEdit(target);
  const last = commitRegion(edit(), fill([0, 1, 2, 3, 4]).indices());
  expect([...values]).toEqual([255, 1, 1, 1, 2, 0, 0, 0]);
  commitRegion(edit(), fill([3]).indices(), last);
  expect([...values]).toEqual([255, 1, 0, 1, 2, 0, 0, 0]);
  expect(history.undo()).toBe(true);
  expect([...values]).toEqual([255, 1, 1, 1, 2, 0, 0, 0]);
});
