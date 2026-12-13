import thresholdVolumeByRange from '../src/utilities/segmentation/thresholdVolumeByRange';
import { display } from '../src/display';
import {
  segmentationId,
  history,
  target,
  sibling,
  modified,
  volume,
  ranges,
  setup,
} from './labelmapEditSetup';

const initial = () => new Uint8Array([0, 0, 2, 255, 0, 0, 0, 1]);
const source = () => volume('scan', new Uint8Array([1, 2, 3, 4, 0, 5, 0, 0]));
const options = { ...target, recordHistory: true, overwrite: false };

test('uses actual segment bindings, excludes range endpoints and protects overwritten siblings during replay', () => {
  const values = initial();
  const mask = setup(values);
  const inputs = ranges(source());
  const run = () => thresholdVolumeByRange(mask, inputs, options);
  display.setReadOnly(sibling, true);
  expect(run()).toBe(mask);
  expect([...values]).toEqual([0, 1, 2, 255, 0, 0, 0, 1]);
  expect(history.undo()).toBe(true);
  expect(values).toEqual(initial());
  display.setReadOnly(sibling, false);
  expect(run()).toBe(mask);
  expect([...values]).toEqual([0, 1, 1, 255, 0, 0, 0, 1]);
  expect(run()).toBe(false);
  display.setReadOnly(sibling, true);
  expect(history.undo()).toBe(false);
  display.setReadOnly(sibling, false);
  expect(history.undo()).toBe(true);
  expect(values).toEqual(initial());
  expect(modified).toHaveBeenCalledTimes(4);
});

test('validates all sources and segment owners before an overwrite can erase any voxel', () => {
  const values = initial();
  const mask = setup(values);
  const inputs = ranges(source());
  const run = (data = inputs) =>
    thresholdVolumeByRange(mask, data, { ...options, overwrite: true });
  expect(() => run([])).toThrow();
  expect(() =>
    run([...inputs, { volume: undefined, lower: 1, upper: 3 }])
  ).toThrow();
  display.setReadOnly({ segmentationId, segmentIndex: 255 }, true);
  expect(run()).toBe(false);
  expect(values).toEqual(initial());
  expect(modified).not.toHaveBeenCalled();
  expect(history.canUndo).toBe(false);
  display.setReadOnly({ segmentationId, segmentIndex: 255 }, false);
  expect(run()).toBe(mask);
  expect([...values]).toEqual([0, 1, 1, 0, 0, 0, 0, 0]);
  expect(history.undo()).toBe(true);
  expect(values).toEqual(initial());
  expect(history.canUndo).toBe(false);
});

test('thresholds a private layer and restores both layers in one step', () => {
  const values = initial();
  values[7] = 0;
  const other = new Uint8Array(8);
  const privateMask = volume('other', other);
  const mask = setup(values, undefined, true);
  const inputs = ranges(source());
  display.setReadOnly(sibling, true);
  expect(thresholdVolumeByRange(mask, inputs, options)).toBe(privateMask);
  expect([...other]).toEqual([0, 1, 0, 0, 0, 0, 0, 0]);
  expect(values[2]).toBe(2);
  display.setReadOnly(sibling, false);
  expect(
    thresholdVolumeByRange(mask, inputs, { ...options, overwrite: true })
  ).toBe(privateMask);
  expect([...other]).toEqual([0, 1, 1, 0, 0, 0, 0, 0]);
  expect(values.every((v) => v === 0)).toBe(true);
  expect(history.undo()).toBe(true);
  expect(values[2]).toBe(2);
  expect(values[3]).toBe(255);
  expect([...other]).toEqual([0, 1, 0, 0, 0, 0, 0, 0]);
});

test('rejects a volume from a different segmentation and ignores bounds outside the grid', () => {
  const values = initial();
  const mask = setup(values);
  const scan = source();
  expect(thresholdVolumeByRange(scan, ranges(scan), options)).toBe(false);
  expect(
    thresholdVolumeByRange(mask, ranges(scan), {
      ...options,
      overwrite: true,
      boundsIJK: [
        [7, 8],
        [0, 1],
        [0, 0],
      ],
    })
  ).toBe(false);
  expect(values).toEqual(initial());
  expect(history.canUndo).toBe(false);
});

test('keeps a later unrecorded edit out of both undo and redo', () => {
  const values = initial();
  const mask = setup(values);
  expect(thresholdVolumeByRange(mask, ranges(source()), options)).toBe(mask);
  values[2] = 255;
  expect(history.undo()).toBe(true);
  expect(values[1]).toBe(0);
  expect(values[2]).toBe(255);
  values[2] = 2;
  expect(history.redo()).toBe(true);
  expect(values[1]).toBe(1);
  expect(values[2]).toBe(2);
});
