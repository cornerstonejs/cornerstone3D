import { Enums, eventTarget, getWebWorkerManager } from '@cornerstonejs/core';
import { interpolate } from '@cornerstonejs/labelmap-interpolation';
import { cropToSegment } from '../../labelmap-interpolation/src/utilities/cropToSegment';
import { context, segmentation } from '../src';
import {
  closeScene,
  history,
  imagePixels,
  lastRefusal,
  layerCount,
  openScene,
  pane,
  refused,
  segmentationId,
  shown,
  voxels,
} from './labelmapScene';

// A segment that takes a small part of a long series. Its interpolation sends
// only that part to the worker, and puts the answer back in its place.

const target = { segmentationId, segmentIndex: 1 };
const FRAME = 16;
const SQUARE = [5, 6, 9, 10];
/** The lesion was drawn on slices 20 and 22. */
const [FIRST, LAST] = [20, 22];
const on = (slice, offsets = SQUARE) => offsets.map((i) => FRAME * slice + i);
const LESION = [20, 21, 22].flatMap((z) => on(z));

/** What the worker got, and how it answers. */
let sent;
let answer;
/** Stands in for the filter: it fills the slices between the drawn ones. */
function fillBetween({ mask }) {
  const first = Math.floor(mask.indexOf(1) / FRAME);
  const last = Math.floor(mask.lastIndexOf(1) / FRAME);
  return mask.map((value, i) => {
    const slice = Math.floor(i / FRAME);
    return slice > first && slice < last
      ? mask[first * FRAME + (i % FRAME)]
      : value;
  });
}

let progress;
const note = ({ detail }) => progress.push(detail.progress);

function open(slices = 40) {
  openScene({
    slices,
    layers: { A: undefined, B: undefined },
    segments: { 1: ['A', 1], 2: ['A', 2], 3: ['B', 1] },
  });
  for (const z of [FIRST, LAST])
    for (const i of SQUARE) imagePixels('A', z).setAtIndex(i, 1);
}

const manager = getWebWorkerManager();
/** The registration of this package. Nothing starts a worker before a task. */
let own;

beforeEach(() => {
  sent = undefined;
  answer = fillBetween;
  jest
    .spyOn(manager, 'executeTask')
    .mockImplementation(async (_worker, _method, input) => {
      sent = structuredClone(input);
      return answer(sent);
    });
  progress = [];
  eventTarget.addEventListener(Enums.Events.WEB_WORKER_PROGRESS, note);
});
afterEach(() => {
  if (own) manager.workerRegistry.interpolation = own;
  eventTarget.removeEventListener(Enums.Events.WEB_WORKER_PROGRESS, note);
  closeScene();
  jest.restoreAllMocks();
});

it.each([40, 400])(
  'sends the slices around the segment, of a series of %i',
  async (slices) => {
    open(slices);
    expect(await interpolate(target)).toBe(true);
    // Three slices with the segment, and as many on each side
    expect(sent.mask.length).toBe(9 * FRAME);
    expect(
      Array.from(sent.mask, (value, i) => (value ? i : -1)).filter(
        (i) => i >= 0
      )
    ).toEqual([...on(3), ...on(5)]);
    expect(sent.geometry).toEqual({
      dimensions: [4, 4, 9],
      origin: [0, 0, 17],
      spacing: [1, 1, 1],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    });
    expect(voxels()).toEqual({ 1: LESION });
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual({ 1: [...on(FIRST), ...on(LAST)] });
    expect(history.canUndo).toBe(false);
  }
);

it('sends the slices up to the end of the series', async () => {
  open(24);
  expect(await interpolate(target)).toBe(true);
  // From slice 17 on, and there are 24
  expect(sent.geometry.dimensions).toEqual([4, 4, 7]);
  expect(voxels()).toEqual({ 1: LESION });
});

it('fills only empty voxels, and keeps other segments in the part and beside it', async () => {
  open();
  const others = { 2: [...on(2, [5]), ...on(21, [5])], 3: on(21, [6]) };
  imagePixels('A', 2).setAtIndex(5, 2);
  imagePixels('A', 21).setAtIndex(5, 2);
  imagePixels('B', 21).setAtIndex(6, 1);
  // This one already overlaps the segment on a slice that was drawn.
  imagePixels('B', 20).setAtIndex(9, 1);
  expect(await interpolate(target)).toBe(true);
  expect(voxels()).toEqual({
    1: LESION.filter((i) => ![...on(21, [5, 6])].includes(i)),
    2: others[2],
    3: [...on(20, [9]), ...others[3]],
  });
  expect(layerCount()).toBe(2);
});

it('previews the same voxels that Accept stores', async () => {
  open();
  const viewport = pane();
  expect(await interpolate({ ...target, viewport, preview: true })).toBe(true);
  expect(shown()).toEqual({ 1: LESION });
  expect(voxels()).toEqual({ 1: [...on(FIRST), ...on(LAST)] });
  expect(segmentation.getPreview(viewport).accept()).toBe(true);
  expect(voxels()).toEqual({ 1: LESION });
});

it.each([
  ['slice positions of the application', { useCustomSlicePositions: true }],
  ['a setting that this version does not know', { labeledSliceIndices: [20] }],
])('sends the whole mask with %s', async (_, configuration) => {
  open();
  expect(await interpolate({ ...target, configuration })).toBe(true);
  expect(sent.geometry.dimensions).toEqual([4, 4, 40]);
  expect(sent.geometry.origin).toEqual([0, 0, 0]);
  expect(sent.configuration).toEqual(configuration);
  expect(voxels()).toEqual({ 1: LESION });
});

it('sends the part with the settings that name no place', async () => {
  open();
  const configuration = {
    axis: 2,
    noHeuristicAlignment: true,
    noUseDistanceTransform: true,
    useCustomSlicePositions: false,
    pipelinesBaseUrl: '/pipelines',
  };
  expect(await interpolate({ ...target, configuration })).toBe(true);
  expect(sent.geometry.dimensions).toEqual([4, 4, 9]);
  expect(sent.configuration).toEqual(configuration);
});

it('uses the settings of the call, also when they change before the worker is free', async () => {
  open();
  const configuration = { axis: 2 };
  manager.executeTask.mockImplementation(async (_worker, _method, input) => {
    // The task waits here for its turn. Only then its input is copied.
    Object.assign(configuration, {
      useCustomSlicePositions: true,
      labeledSliceIndices: [3, 5],
    });
    await Promise.resolve();
    sent = structuredClone(input);
    return fillBetween(sent);
  });
  expect(await interpolate({ ...target, configuration })).toBe(true);
  expect(sent.configuration).toEqual({ axis: 2 });
  expect(sent.geometry.dimensions).toEqual([4, 4, 9]);
  expect(voxels()).toEqual({ 1: LESION });
});

describe('an answer that is no mask of the part', () => {
  const [size, values] = [
    'Result dimensions must match the segment mask',
    'Expected a binary segment mask',
  ];
  it.each([
    ['is too short', () => new Uint8Array(9 * FRAME - 1).fill(1), size],
    ['has the size of the whole mask', () => new Uint8Array(40 * FRAME), size],
    ['has other values', ({ mask }) => mask.map((v) => 2 * v), values],
    // As a byte these two are 1.
    [
      'has numbers that need 16 bits',
      ({ mask }) => Uint16Array.from(mask, (v) => 257 * v),
      values,
    ],
    [
      'has fractions',
      ({ mask }) => Float32Array.from(mask, (v) => 1.75 * v),
      values,
    ],
  ])('is refused when it %s', async (_, reply, message) => {
    open();
    answer = reply;
    await expect(interpolate(target)).rejects.toThrow(message);
    expect(voxels()).toEqual({ 1: [...on(FIRST), ...on(LAST)] });
    expect(history.canUndo).toBe(false);
    expect(progress).toEqual([0, 100]);
  });
});

it('refuses a part with a wrong value under another segment', async () => {
  open();
  imagePixels('B', 21).setAtIndex(1, 1);
  answer = (input) => {
    const filled = fillBetween(input);
    filled[(21 - input.geometry.origin[2]) * FRAME + 1] = 2;
    return filled;
  };
  await expect(interpolate(target)).rejects.toThrow(
    'Expected a binary segment mask'
  );
  expect(sent.geometry.dimensions).toEqual([4, 4, 9]);
  expect(voxels()).toEqual({ 1: [...on(FIRST), ...on(LAST)], 3: on(21, [1]) });
  expect(history.canUndo).toBe(false);
});

describe('a worker of the application', () => {
  const replace = () => {
    own = manager.workerRegistry.interpolation;
    manager.registerWorker('interpolation', () => undefined, {
      overwrite: true,
    });
  };

  it('that takes the place of ours gets the whole mask', async () => {
    open();
    await interpolate(target);
    expect(sent.geometry.dimensions).toEqual([4, 4, 9]);
    history.undo();
    replace();
    expect(await interpolate(target)).toBe(true);
    expect(sent.geometry.dimensions).toEqual([4, 4, 40]);
    expect(voxels()).toEqual({ 1: LESION });
  });

  it('that comes when the settings are read does too', async () => {
    open();
    const read = jest.fn(() => {
      replace();
      return 2;
    });
    const configuration = {
      get axis() {
        return read();
      },
    };
    expect(await interpolate({ ...target, configuration })).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
    expect(sent.geometry.dimensions).toEqual([4, 4, 40]);
    expect(sent.configuration).toEqual({ axis: 2 });
    expect(voxels()).toEqual({ 1: LESION });
  });

  it('that comes when the interpolation tells its start does too', async () => {
    open();
    const onStart = ({ detail }) => detail.progress === 0 && replace();
    eventTarget.addEventListener(Enums.Events.WEB_WORKER_PROGRESS, onStart);
    try {
      expect(await interpolate(target)).toBe(true);
    } finally {
      eventTarget.removeEventListener(
        Enums.Events.WEB_WORKER_PROGRESS,
        onStart
      );
    }
    expect(sent.geometry.dimensions).toEqual([4, 4, 40]);
    expect(voxels()).toEqual({ 1: LESION });
  });
});

describe('without a result', () => {
  const before = { 1: [...on(FIRST), ...on(LAST)] };
  let viewport;
  it.each([
    [
      'the worker fails',
      () => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        throw new Error('WASM');
      },
      before,
      undefined,
    ],
    ['the worker has no answer', () => undefined, before, undefined],
    [
      'the user cancels',
      (input) => {
        context.forViewport(viewport).cancel();
        return fillBetween(input);
      },
      before,
      undefined,
    ],
    [
      'a voxel changes in the meantime',
      (input) => {
        imagePixels('A', 30).setAtIndex(0, 1);
        return fillBetween(input);
      },
      { 1: [...before[1], 30 * FRAME] },
      'changedWhileRunning',
    ],
  ])('the mask stays when %s', async (_, reply, expected, reason) => {
    open();
    viewport = pane();
    answer = reply;
    expect(await interpolate({ ...target, viewport })).toBe(false);
    expect(voxels()).toEqual(expected);
    expect(history.canUndo).toBe(false);
    expect(progress).toEqual([0, 100]);
    if (reason) expect(lastRefusal()).toBe(reason);
    else expect(refused).not.toHaveBeenCalled();
  });

  it('an empty segment still tells its progress', async () => {
    open();
    expect(await interpolate({ ...target, segmentIndex: 3 })).toBe(false);
    expect(progress).toEqual([0, 100]);
    expect(voxels()).toEqual(before);
  });
});

describe('the part of a mask', () => {
  const dimensions = [30, 20, 10];
  const [columns, rows, slices] = dimensions;
  const at = ([i, j, k]) => (k * rows + j) * columns + i;
  const geometry = {
    dimensions,
    origin: [-7, 40, 5],
    spacing: [0.5, 2, 3],
    // Columns run to the back, rows down, and slices to the left.
    direction: [0, 1, 0, 0, 0, -1, -1, 0, 0],
  };
  const maskWith = (...voxels) => {
    const mask = new Uint8Array(columns * rows * slices);
    for (const voxel of voxels) mask[at(voxel)] = 1;
    return mask;
  };

  it('has the segment with a border as wide as the box around it, and its place', () => {
    // 5 columns, 2 rows and 3 slices
    const mask = maskWith([12, 8, 4], [16, 9, 4], [14, 8, 6]);
    const part = cropToSegment({ mask, geometry });
    expect(part.geometry).toEqual({
      ...geometry,
      dimensions: [15, 6, 9],
      // The voxel at column 7, row 6 and slice 1
      origin: [-7 - 1 * 3, 40 + 7 * 0.5, 5 - 6 * 2],
    });
    const inPart = ([i, j, k]) => (k * 6 + j) * 15 + i;
    const expected = new Uint8Array(15 * 6 * 9);
    for (const voxel of [
      [5, 2, 3],
      [9, 3, 3],
      [7, 2, 5],
    ])
      expected[inPart(voxel)] = 1;
    expect(part.mask).toEqual(expected);

    // Its first and its last voxel go back to their places.
    const filtered = part.mask.slice();
    filtered[0] = filtered[filtered.length - 1] = 1;
    part.paste(filtered);
    expect(mask).toEqual(
      maskWith([12, 8, 4], [16, 9, 4], [14, 8, 6], [7, 6, 1], [21, 11, 9])
    );
  });

  it('ends at the borders of the mask', () => {
    const mask = maskWith([0, 0, 0], [3, 1, 0], [2, 1, 9]);
    const { geometry: place } = cropToSegment({ mask, geometry });
    expect(place.dimensions).toEqual([8, 4, 10]);
    expect(place.origin).toEqual(geometry.origin);
  });

  it('is nothing for an empty mask, and for a segment that needs all of it', () => {
    expect(cropToSegment({ mask: maskWith(), geometry })).toBeUndefined();
    const corners = maskWith([0, 0, 0], [29, 19, 9]);
    expect(cropToSegment({ mask: corners, geometry })).toBeUndefined();
  });
});
