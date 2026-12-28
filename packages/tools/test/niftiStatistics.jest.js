import { cache, volumeLoader } from '@cornerstonejs/core';

jest.mock('comlink', () => ({
  ...jest.requireActual('comlink'),
  expose: (worker) => (globalThis.mockComputeWorker = worker),
}));

import * as segmentation from '../src/stateManagement/segmentation';
import { createMask, measure } from './statisticsSetup';
import { niftiFile } from '../../nifti-volume-loader/test/niftiFile';
import {
  imageIdsOf,
  loadImages,
  setupNiftiLoader,
} from '../../nifti-volume-loader/test/niftiServer';

// Statistics of segments on real NIfTI files, by the real loader and worker.

let cleanUp;
beforeEach(() => {
  cleanUp = setupNiftiLoader();
});
afterEach(() => cleanUp());

const SLICE = 256;
const FILES = {
  'a fraction map in INT16': {
    type: 'INT16',
    slope: 0.01,
    inter: -2,
    raw: (i) => 240 + (i % 51),
  },
  'UINT16 above 32767': { type: 'UINT16', raw: (i) => 40000 + (i % 51) },
  'UINT8 with a slope only': { type: 'UINT8', slope: 3, raw: (i) => i % 251 },
  'INT16 with an intercept only': {
    type: 'INT16',
    inter: -1000,
    raw: (i) => i % 4096,
  },
  'big-endian FLOAT64': {
    type: 'FLOAT64',
    littleEndian: false,
    raw: (i) => (i % 7) / 10,
  },
};

/** The statistics of the middle slice, from the stored values themselves. */
function truthOf({ slope = 1, inter = 0, raw }) {
  const values = Array.from(
    { length: SLICE },
    (_, i) => raw(SLICE + i) * slope + inter
  );
  const mean = values.reduce((sum, value) => sum + value, 0) / SLICE;

  return { mean, min: Math.min(...values), max: Math.max(...values) };
}

function expectStatistics(stats, truth) {
  // A float has 7 digits.
  const near = (value) => Math.max(1e-6, Math.abs(value) * 1e-6);

  for (const name of ['mean', 'min', 'max']) {
    const value = [stats[name].value].flat()[0];
    expect(Math.abs(value - truth[name])).toBeLessThan(near(truth[name]));
  }
  expect(stats.count.value).toBe(SLICE);
}

describe.each(Object.keys(FILES))('statistics on %s', (name) => {
  it.each([
    ['a volume made first', false],
    ['a volume made after its images', true],
  ])('%s', async (_name, imagesFirst) => {
    const imageIds = await imageIdsOf(niftiFile(FILES[name]));
    if (imagesFirst) {
      await loadImages(imageIds);
    }
    const volumeId = `cornerstoneStreamingImageVolume:${name}:${imagesFirst}`;
    const volume = await volumeLoader.createAndCacheVolume(volumeId, {
      imageIds,
    });
    await new Promise((resolve) => volume.load(resolve));
    const mask = volumeLoader.createAndCacheDerivedLabelmapVolume(volumeId, {
      volumeId: 'mask',
    });
    for (let i = SLICE; i < 2 * SLICE; i++) {
      mask.voxelManager.setAtIndex(i, 1);
    }
    segmentation.addSegmentations([
      {
        segmentationId: 'seg',
        representation: {
          type: 'Labelmap',
          data: { volumeId: 'mask', referencedVolumeId: volumeId },
        },
      },
    ]);

    expectStatistics(await measure('seg'), truthOf(FILES[name]));
  });

  it('images without a volume', async () => {
    const imageIds = await imageIdsOf(niftiFile(FILES[name]));
    await loadImages(imageIds);
    createMask('seg', [imageIds[1]], () => 1);

    expect(cache.getVolumes()).toHaveLength(0);
    expectStatistics(await measure('seg'), truthOf(FILES[name]));
  });
});
