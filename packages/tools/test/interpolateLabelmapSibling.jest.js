import {
  cache,
  Enums,
  eventTarget,
  getWebWorkerManager,
} from '@cornerstonejs/core';
import { interpolate } from '@cornerstonejs/labelmap-interpolation';
import {
  closeScene,
  history,
  imagePixels,
  lastRefusal,
  openScene,
  pane,
  segmentationId,
} from './labelmapScene';

// One image of the other layer is missing. A voxel that the application writes to
// another image of that layer during the interpolation still refuses the result.

const FRAME = 16;
const MISSING = 'B:1:39';
const { WEB_WORKER_PROGRESS } = Enums.Events;

beforeEach(() => {
  openScene({
    slices: 40,
    layers: { A: undefined, B: undefined },
    segments: { 1: ['A', 1], 2: ['A', 2], 3: ['B', 1] },
  });
  for (const z of [20, 22]) imagePixels('A', z).setAtIndex(5, 1);
  jest
    .spyOn(getWebWorkerManager(), 'executeTask')
    .mockImplementation(async (_worker, _method, { mask, geometry }) => {
      const filled = mask.slice();
      filled[(21 - geometry.origin[2]) * FRAME + 5] = 1;
      return filled;
    });
});
afterEach(() => {
  closeScene();
  jest.restoreAllMocks();
});

it.each([
  ['with all images', false, 21],
  ['when an image is missing, on the slice that is filled', true, 21],
  ['when an image is missing, on another slice', true, 32],
])('a voxel of another layer counts %s', async (_, isMissing, slice) => {
  if (isMissing) cache.removeImageLoadObject(MISSING, { force: true });
  const write = ({ detail }) =>
    detail.progress === 100 && imagePixels('B', slice).setAtIndex(5, 1);
  eventTarget.addEventListener(WEB_WORKER_PROGRESS, write);
  let stored;
  try {
    stored = await interpolate({
      segmentationId,
      segmentIndex: 1,
      viewport: pane(),
    });
  } finally {
    eventTarget.removeEventListener(WEB_WORKER_PROGRESS, write);
  }
  expect(stored).toBe(false);
  expect(lastRefusal()).toBe('changedWhileRunning');
  expect(imagePixels('B', slice).getAtIndex(5)).toBe(1);
  expect(imagePixels('A', 21).getAtIndex(5)).toBe(0);
  expect(history.canUndo).toBe(false);
});
