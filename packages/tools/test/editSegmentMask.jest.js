import { display } from '../src/display';
import { segmentation } from '../src';
import {
  history,
  modified,
  setup,
  sibling,
  target,
  volume,
} from './labelmapEditSetup';

function start(compute) {
  const values = new Uint8Array([0, 1, 2, 255, 0, 0, 0, 0]);
  setup(values);
  const job = segmentation.editSegmentMask(target, compute, {
    recordHistory: true,
  });
  return { job, values };
}
test('gives the worker just one binary segment, protects other owners and supports a returned mask', async () => {
  const { job, values } = start(async ({ mask, dimensions, signal }) => {
    expect([...mask]).toEqual([0, 1, 0, 0, 0, 0, 0, 0]);
    expect(dimensions).toEqual([4, 2, 1]);
    expect(signal.aborted).toBe(false);
    mask.set([1, 0, 1, 1]);
    return mask;
  });
  display.setReadOnly(sibling, true);
  expect(await job).toBe(true);
  expect([...values]).toEqual([1, 0, 2, 1, 0, 0, 0, 0]);
  expect(modified).toHaveBeenCalledTimes(1);
  expect(history.undo()).toBe(true);
  expect([...values]).toEqual([0, 1, 2, 255, 0, 0, 0, 0]);
  expect(history.redo()).toBe(true);
  expect([...values]).toEqual([1, 0, 2, 1, 0, 0, 0, 0]);
});
test('an in-place worker never edits the committed labelmap while computing', async () => {
  const { job, values } = start(async ({ mask }) => {
    mask.fill(1);
    await Promise.resolve();
    return mask;
  });
  expect(values[0]).toBe(0);
  values[6] = 1;
  expect(await job).toBe(false);
  expect([...values]).toEqual([0, 1, 2, 255, 0, 0, 1, 0]);
  expect(history.canUndo).toBe(false);
  expect(modified).not.toHaveBeenCalled();
});
test('sees an unreported change on a different layer and discards the whole result', async () => {
  const other = new Uint8Array(8);
  volume('other', other);
  const values = new Uint8Array(8);
  setup(values, undefined, true);
  const job = segmentation.editSegmentMask(target, ({ mask }) => mask.fill(1));
  values[6] = 2;
  expect(await job).toBe(false);
  expect(other.every((v) => !v)).toBe(true);
});
test('undo during calculation invalidates a job even when a redo restores the original values', async () => {
  const { job } = start(({ mask }) => mask.fill(1));
  expect(await job).toBe(true);
  const pending = segmentation.editSegmentMask(target, ({ mask }) =>
    mask.fill(0)
  );
  expect(history.undo()).toBe(true);
  expect(history.redo()).toBe(true);
  expect(await pending).toBe(false);
  expect(modified).toHaveBeenCalledTimes(3);
});
test('rechecks access after waiting for a history group and keeps its step independent', async () => {
  history.startGroupRecording();
  const { job, values } = start(({ mask }) => mask.fill(1));
  await Promise.resolve();
  expect(values[0]).toBe(0);
  history.push({ id: 'other', restoreMemo: jest.fn() });
  history.endGroupRecording();
  expect(await job).toBe(true);
  expect(history.undo()).toBe(true);
  expect(values[0]).toBe(0);
  expect(history.canUndo).toBe(true);
});
test('clearing a group settles the queued job without writing', async () => {
  history.startGroupRecording();
  const { job, values } = start(({ mask }) => mask.fill(1));
  await Promise.resolve();
  history.clear();
  expect(await job).toBe(false);
  expect(values[0]).toBe(0);
});
test('never applies work after removal and ID reuse', async () => {
  const { job } = start(({ mask }) => mask.fill(1));
  segmentation.removeSegmentation(target.segmentationId);
  segmentation.addSegmentations([
    {
      segmentationId: target.segmentationId,
      segments: { 7: {} },
      representation: { type: 'Labelmap', data: { volumeId: 'mask' } },
    },
  ]);
  expect(await job).toBe(false);
});
test('refused, unchanged and malformed masks write nothing', async () => {
  const { job, values } = start(({ mask }) => mask);
  expect(await job).toBe(false);
  await expect(
    segmentation.editSegmentMask(target, () => new Uint8Array(2))
  ).rejects.toThrow();
  await expect(
    segmentation.editSegmentMask(target, ({ mask }) => mask.fill(2))
  ).rejects.toThrow();
  display.setReadOnly(target, true);
  const compute = jest.fn();
  expect(await segmentation.editSegmentMask(target, compute)).toBe(false);
  expect(compute).not.toHaveBeenCalled();
  expect(modified).not.toHaveBeenCalled();
  expect(history.canUndo).toBe(false);
  expect(values[0]).toBe(0);
});
