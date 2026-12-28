import { cache, getWebWorkerManager, volumeLoader } from '@cornerstonejs/core';
import { createPositionCallback } from '@cornerstonejs/core/utilities/createPositionCallback';

jest.mock('comlink', () => ({
  ...jest.requireActual('comlink'),
  expose: (worker) => (globalThis.mockComputeWorker = worker),
}));
jest.mock('@cornerstonejs/core/utilities/createPositionCallback', () => {
  const { createPositionCallback } = jest.requireActual(
    '@cornerstonejs/core/utilities/createPositionCallback'
  );
  return { createPositionCallback: jest.fn(createPositionCallback) };
});

import {
  createMask,
  createMaskImages,
  createMaskVolume,
  createSeries,
  measure,
  square,
} from './statisticsSetup';
import * as segmentation from '../src/stateManagement/segmentation';
import { computeMetabolicStats } from '../src/utilities/segmentation/computeMetabolicStats';
import { getSegmentLargestBidirectional } from '../src/utilities/segmentation/getSegmentLargestBidirectional';

// What a measurement of a segment copies. A lesion lies on a few slices, and a
// series can have thousands. The copies of a whole CT and its mask took more
// than a gigabyte and froze the page, for each segment and after each edit.
// These tests count the copies and not the time.

const SLICES = 40;
const PIXELS = 16 * 16;
const MASKED = [7, 8, 31];
/** The bytes of a voxel: one of the mask, four of the image (Float32Array). */
const [MASK, IMAGE] = [1, 4];

const numberOf = (id) => Number(id.split(/[:_]/).pop());
/** Segment 1 on three slices, and another one on all slices. */
const lesion = (i, j, id) => {
  if (MASKED.includes(numberOf(id)) && square(i, j)) return 1;
  return (i + j) % 3 === 0 ? 5 : 0;
};

/** The bytes that a message to the worker copies. A part of an array takes the
 * whole array along. */
function bytesOf(message) {
  const buffers = new Set();
  const visit = (value) => {
    if (ArrayBuffer.isView(value)) buffers.add(value.buffer);
    else if (value instanceof Map) value.forEach(visit);
    else if (value && typeof value === 'object')
      Object.values(value).forEach(visit);
  };
  visit(message);
  return [...buffers].reduce((sum, { byteLength }) => sum + byteLength, 0);
}

const sentBytes = () =>
  getWebWorkerManager().executeTask.mock.calls.map(([, , message]) =>
    bytesOf(message)
  );

/** Lists the volumes that are copied as a whole from here on. */
function watchWholeCopies() {
  const copies = [];
  for (const { volumeId, voxelManager } of cache.getVolumes()) {
    const copy = voxelManager.getCompleteScalarDataArray;
    jest
      .spyOn(voxelManager, 'getCompleteScalarDataArray')
      .mockImplementation(() => {
        copies.push(volumeId);
        return copy();
      });
  }
  return copies;
}

const POSITIONS = Array.from({ length: SLICES }, (_, k) => 2 * k);
const LAYOUTS = {
  'mask images': (id, ids, segmentAt) =>
    createMask(id, ids, segmentAt, { referencedVolumeId: 'volume' }),
  'a mask volume': (id, _ids, segmentAt) =>
    createMaskVolume(id, 'volume', segmentAt),
};

async function setup(layout, modality = 'PT') {
  const ids = await createSeries('series', POSITIONS, { modality });
  await volumeLoader.createAndCacheVolumeFromImages('volume', ids);
  LAYOUTS[layout]('seg', ids, lesion);
  return ids;
}

/** Runs a measurement a second time. The first one makes the volumes of masks
 * that are images. */
async function watch(run) {
  await run();
  getWebWorkerManager().executeTask.mockClear();
  const copies = watchWholeCopies();
  return { result: await run(), copies };
}

// Segments that overlap have a layer each, and often the same label on it.
describe('With a layer for each segment', () => {
  const setupLayers = async () => {
    const ids = await createSeries('series', POSITIONS);
    await volumeLoader.createAndCacheVolumeFromImages('volume', ids);
    const layer = (labelmapId, slices) => ({
      labelmapId,
      storageKind: 'stack',
      referencedImageIds: ids,
      referencedVolumeId: 'volume',
      imageIds: createMaskImages(ids, (i, j, id) =>
        slices.includes(numberOf(id)) ? square(i, j) : 0
      ).map(({ imageId }) => imageId),
    });
    segmentation.addSegmentations([
      {
        segmentationId: 'seg',
        segments: { 1: {}, 2: {} },
        representation: {
          type: 'Labelmap',
          data: {
            primaryLabelmapId: 'a',
            labelmaps: { a: layer('a', [3, 4]), b: layer('b', MASKED) },
            segmentBindings: {
              1: { labelmapId: 'a', labelValue: 1 },
              2: { labelmapId: 'b', labelValue: 1 },
            },
          },
        },
      },
    ]);
  };

  it('the statistics of one copy its slices only', async () => {
    await setupLayers();
    const { result, copies } = await watch(() =>
      measure('seg', { segmentIndices: 2 })
    );
    expect(result.count.value).toBe(4 * MASKED.length);
    expect(sentBytes()).toEqual([MASKED.length * PIXELS * (MASK + IMAGE)]);
    expect(copies).toEqual([]);
  });

  // The layers join as whole volumes, on the page.
  it('those of a union send its slices only, and copy no other image', async () => {
    await setupLayers();
    const { result, copies } = await watch(() =>
      measure('seg', { segmentIndices: [1, 2] })
    );
    const slices = MASKED.length + 2;
    expect(result.count.value).toBe(4 * slices);
    expect(sentBytes()).toEqual([slices * PIXELS * (MASK + IMAGE)]);
    expect(copies).toHaveLength(2);
    expect(copies).not.toContain('volume');
  });
});

describe.each(Object.keys(LAYOUTS))('With %s', (layout) => {
  it.each([
    ['a CT', 'CT', 1],
    // With the SUV peak, which reads the spheres around ten voxels.
    ['a PET', 'PT', 1],
    ['a CT, for a union,', 'CT', [2, 1]],
  ])(
    'the statistics on %s copy the slices of the segment only',
    async (_name, modality, segmentIndices) => {
      await setup(layout, modality);
      const { result, copies } = await watch(() =>
        measure('seg', { segmentIndices })
      );
      expect(result.count.value).toBe(4 * MASKED.length);
      expect(!!result.peakValue).toBe(modality === 'PT');
      expect(sentBytes()).toEqual([MASKED.length * PIXELS * (MASK + IMAGE)]);
      expect(copies).toEqual([]);
    }
  );

  it('the metabolic volume copies the slices of the union only', async () => {
    const ids = await setup(layout);
    // On a slice of its own, and on one of the other mask.
    LAYOUTS[layout]('other', ids, (i, j, id) =>
      [8, 20].includes(numberOf(id)) ? square(i, j) : 0
    );
    const { result, copies } = await watch(() =>
      computeMetabolicStats({
        segmentationIds: ['seg', 'other'],
        segmentIndex: 1,
      })
    );
    expect(result.tmtv).toBeCloseTo((4 * 4 * 2) / 1000, 9);
    expect(sentBytes()).toEqual([4 * PIXELS * (MASK + IMAGE)]);
    expect(copies).toEqual([]);
  });

  it('the largest bidirectional copies the slices of the segment only', async () => {
    await setup(layout);
    const { result, copies } = await watch(() =>
      getSegmentLargestBidirectional({
        segmentationId: 'seg',
        segmentIndices: [1],
      })
    );
    expect(result).toHaveLength(1);
    expect(sentBytes()).toEqual([MASKED.length * PIXELS * MASK]);
    expect(copies).toEqual([]);
  });
});

// Such a segment has nothing to leave out, so it must not pay for the slices. A
// loop that started again for each of them made its statistics 8% slower than
// those of the whole volume. Each start makes the positions of the voxels anew.
it('the statistics of a segment that fills the series are one loop', async () => {
  const ids = await createSeries('series', POSITIONS, { modality: 'CT' });
  await volumeLoader.createAndCacheVolumeFromImages('volume', ids);
  createMask('seg', ids, () => 1, { referencedVolumeId: 'volume' });
  createPositionCallback.mockClear();
  const { count } = await measure('seg');
  expect(count.value).toBe(PIXELS * SLICES);
  expect(createPositionCallback).toHaveBeenCalledTimes(1);
});

// The slices of a volume that an application made are parts of one array.
it('no slice takes the array along that it is a part of', async () => {
  const geometry = {
    dimensions: [16, 16, SLICES],
    spacing: [1, 1, 2],
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    metadata: { FrameOfReferenceUID: 'frame', Modality: 'CT' },
  };
  const { imageIds } = volumeLoader.createLocalVolume('volume', {
    ...geometry,
    scalarData: new Float32Array(PIXELS * SLICES).fill(3),
  });
  volumeLoader.createLocalVolume('labels', {
    ...geometry,
    scalarData: Uint8Array.from({ length: PIXELS * SLICES }, (_, n) =>
      lesion(n % 16, (n >> 4) % 16, imageIds[n >> 8])
    ),
  });
  segmentation.addSegmentations([
    {
      segmentationId: 'seg',
      representation: {
        type: 'Labelmap',
        data: { volumeId: 'labels', referencedVolumeId: 'volume' },
      },
    },
  ]);
  expect(cache.getImage(imageIds[1]).getPixelData().buffer.byteLength).toBe(
    PIXELS * SLICES * IMAGE
  );

  const { count } = await measure('seg');
  expect(count.value).toBe(4 * MASKED.length);
  await computeMetabolicStats({ segmentationIds: ['seg'], segmentIndex: 1 });
  await getSegmentLargestBidirectional({
    segmentationId: 'seg',
    segmentIndices: [1],
  });
  const pixels = MASKED.length * PIXELS;
  expect(sentBytes()).toEqual([
    pixels * (MASK + IMAGE),
    pixels * (MASK + IMAGE),
    pixels * MASK,
  ]);
});
