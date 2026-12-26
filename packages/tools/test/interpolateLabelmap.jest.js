import { getWebWorkerManager } from '@cornerstonejs/core';
import { interpolate } from '@cornerstonejs/labelmap-interpolation';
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
  voxels,
} from './labelmapScene';

const target = { segmentationId, segmentIndex: 1 };
const square = [5, 6, 9, 10];
const on = (slice, offsets = square) => offsets.map((i) => 16 * slice + i);

/** The filter sees one binary segment and fills every slice between its
 * first and last one. Real ITK output on such squares does the same. */
let sent;
beforeEach(() => {
  const manager = getWebWorkerManager();
  jest.spyOn(manager, 'registerWorker').mockImplementation(() => {});
  jest
    .spyOn(manager, 'executeTask')
    .mockImplementation(async (_worker, _method, input) => {
      sent = structuredClone(input);
      const result = new Uint8Array(input.mask.length);
      for (const i of [0, 1, 2, 3, 4].flatMap((z) => on(z))) result[i] = 1;
      return result;
    });
  openScene({
    slices: 5,
    layers: { A: undefined, B: undefined },
    segments: { 1: ['A', 1], 2: ['A', 2], 3: ['B', 1] },
  });
  for (const i of square)
    for (const z of [0, 4]) imagePixels('A', z).setAtIndex(i, 1);
  // One lesion shares the layer of the organ, and one has its own.
  imagePixels('A', 2).setAtIndex(5, 2);
  imagePixels('B', 3).setAtIndex(6, 1);
  // The organ already overlaps a segment on a slice that was drawn.
  imagePixels('B', 0).setAtIndex(9, 1);
});
afterEach(() => {
  closeScene();
  jest.restoreAllMocks();
});
const lesions = { 2: [37], 3: [9, 54] };
const filled = [0, 1, 2, 3, 4].flatMap((z) => on(z));
const organ = filled.filter((i) => i !== 37 && i !== 54);

it.each(['all', 'visible', 'none'])(
  'fills only empty voxels and keeps the segments between the slices (%s)',
  async (mode) => {
    setMode(mode);
    const before = voxels();
    expect(await interpolate({ ...target, viewport: pane() })).toBe(true);
    expect([...new Set(sent.mask)]).toEqual([0, 1]);
    expect(sent.geometry).toEqual({
      dimensions: [4, 4, 5],
      origin: [0, 0, 0],
      spacing: [1, 1, 1],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    });
    expect(voxels()).toEqual({ 1: organ, ...lesions });
    expect(layerCount()).toBe(2);
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual(before);
    expect(history.canUndo).toBe(false);
  }
);

it('previews the same voxels that Accept stores', async () => {
  const { segmentation } = require('../src');
  const viewport = pane();
  expect(await interpolate({ ...target, viewport, preview: true })).toBe(true);
  expect(shown()).toEqual({ 1: organ, ...lesions });
  expect(segmentation.getPreview(viewport).accept()).toBe(true);
  expect(voxels()).toEqual({ 1: organ, ...lesions });
});

it('returns false for a missing segment and for a failed worker', async () => {
  expect(await interpolate({ ...target, segmentIndex: 9 })).toBe(false);
  expect(getWebWorkerManager().executeTask).not.toHaveBeenCalled();
  getWebWorkerManager().executeTask.mockRejectedValue(new Error('WASM'));
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  expect(await interpolate(target)).toBe(false);
  expect(segment(2)).toBeDefined();
  expect(history.canUndo).toBe(false);
});

it('refuses a wrong value of the worker, also under another segment', async () => {
  const before = voxels();
  getWebWorkerManager().executeTask.mockImplementation(
    async (_worker, _method, { mask }) => {
      const result = mask.slice();
      result[on(1)[0]] = 1;
      // Segment 2 has this voxel.
      result[lesions[2][0]] = 2;
      return result;
    }
  );
  await expect(interpolate(target)).rejects.toThrow(
    'Expected a binary segment mask'
  );
  expect(voxels()).toEqual(before);
  expect(history.canUndo).toBe(false);
});

it('needs images that are one regular grid', async () => {
  closeScene();
  openScene({ slices: 4, gap: true });
  imagePixels('A', 0).setAtIndex(5, 1);
  imagePixels('A', 3).setAtIndex(5, 1);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  expect(await interpolate(target)).toBe(false);
  expect(getWebWorkerManager().executeTask).not.toHaveBeenCalled();
  expect(voxels()).toEqual({ 1: [5, 53] });
});
