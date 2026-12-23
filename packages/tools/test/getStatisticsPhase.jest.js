import { cache, utilities } from '@cornerstonejs/core';
import StreamingDynamicImageVolume from '@cornerstonejs/core/cache/classes/StreamingDynamicImageVolume';

jest.mock('comlink', () => ({
  ...jest.requireActual('comlink'),
  expose: (worker) => (globalThis.mockComputeWorker = worker),
}));

import { createMask, createSeries, measure } from './statisticsSetup';
import { getUniqueSegmentIndices } from '../src/utilities/segmentation/getUniqueSegmentIndices';
import { getSegmentLargestBidirectional } from '../src/utilities/segmentation/getSegmentLargestBidirectional';

const PHASES = [1, 2, 3, 4];

/**
 * A 4D PET whose value is 100 times its phase, and a mask that covers phases 1
 * (16 voxels a slice) and 3 (64 voxels a slice).
 */
async function setup(
  positions,
  { volume: withVolume = true, missing = [] } = {}
) {
  const count = positions.length;
  const ids = await createSeries(
    'pet',
    PHASES.flatMap(() => positions),
    {
      modality: 'PT',
      phases: PHASES.flatMap((phase) => positions.map(() => phase)),
      value: (k) => 100 * (Math.floor(k / count) + 1),
    }
  );
  const groups = PHASES.map((phase) =>
    ids.slice((phase - 1) * count, phase * count)
  );
  let volume;
  if (withVolume) {
    const dimensions = [16, 16, count];
    volume = new StreamingDynamicImageVolume(
      {
        volumeId: 'pet-volume',
        metadata: { FrameOfReferenceUID: 'frame', Modality: 'PT' },
        dimensions,
        spacing: [1, 1, positions[1] - positions[0]],
        origin: [0, 0, positions[0]],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        imageIds: ids,
        imageIdGroups: groups,
        splittingTag: 'TemporalPositionIdentifier',
        numberOfComponents: 1,
        dataType: 'Float32Array',
        voxelManager:
          utilities.VoxelManager.createScalarDynamicVolumeVoxelManager({
            dimensions,
            imageIdGroups: groups,
            dimensionGroupNumber: 1,
            numberOfComponents: 1,
            dataType: 'Float32Array',
          }),
      },
      { imageIds: ids, loadStatus: { loaded: true, callbacks: [] } }
    );
    cache.putVolumeSync('pet-volume', volume);
  }
  createMask(
    'seg',
    [...groups[0], ...groups[2].filter((_, z) => !missing.includes(z))],
    (i, j, id) => {
      const end = groups[0].includes(id) ? 8 : 12;
      return i >= 4 && i < end && j >= 4 && j < end ? 1 : 0;
    },
    withVolume ? { referencedVolumeId: 'pet-volume' } : {}
  );
  return { volume, groups };
}

/** A pane over the PET, with a phase of its own or that of the volume. */
function pane(groups, volume, own, imageIdOf) {
  const phase = () => own ?? volume.dimensionGroupNumber;
  return {
    id: 'pane',
    type: 'planar',
    getViewState: () => (own ? { dimensionGroupNumber: own } : {}),
    // A pane that cuts across the slices is on none of the images.
    getCurrentImageId: () => imageIdOf?.(phase()),
    getImageIds: () => groups.flat(),
    getVolumeIds: () => (volume ? [volume.volumeId] : []),
    getDisplaySets: () => [{ displaySetId: 'pet' }],
    getFrameOfReferenceUID: () => 'frame',
    getViewReference: () => ({
      displaySetId: 'pet',
      volumeId: volume?.volumeId,
      dimensionGroupNumber: phase(),
    }),
  };
}

const summary = (stats) =>
  stats && `mean ${stats.mean.value} over ${stats.count.value}`;
const EXPECTED = {
  1: 'mean 100 over 48',
  2: undefined,
  3: 'mean 300 over 192',
  4: undefined,
};
// The mask stays on the last phase that it covers, so the order matters.
const ORDER = [1, 2, 3, 4, 2, 1];

describe.each([
  ['even slices', [0, 2, 4]],
  ['a missing slice', [0, 2, 6]],
])('statistics of a 4D mask over %s', (_name, positions) => {
  it('never read the mask of another phase without a viewport', async () => {
    const { volume } = await setup(positions);
    for (const phase of ORDER) {
      volume.dimensionGroupNumber = phase;
      expect(summary(await measure('seg'))).toBe(EXPECTED[phase]);
    }
  });

  it.each([
    ['on the images', (groups) => (phase) => groups[phase - 1][0]],
    ['across the slices', () => undefined],
  ])('follow a pane %s that follows the volume', async (_pane, imageOf) => {
    const { volume, groups } = await setup(positions);
    const viewport = pane(groups, volume, undefined, imageOf(groups));
    for (const phase of ORDER) {
      volume.dimensionGroupNumber = phase;
      const stats = await measure('seg', { viewport });
      expect(summary(stats)).toBe(EXPECTED[phase]);
    }
  });

  it('follow a pane with its own phase', async () => {
    const { volume, groups } = await setup(positions);
    volume.dimensionGroupNumber = 3;
    for (const phase of ORDER) {
      const viewport = pane(groups, volume, phase);
      const stats = await measure('seg', { viewport });
      expect(summary(stats)).toBe(EXPECTED[phase]);
    }
  });

  it('follow a pane that shows the images without a volume', async () => {
    const { groups } = await setup(positions, { volume: false });
    for (const phase of ORDER) {
      const viewport = pane(
        groups,
        undefined,
        phase,
        (shown) => groups[shown - 1][1]
      );
      const stats = await measure('seg', { viewport });
      expect(summary(stats)).toBe(EXPECTED[phase]);
    }
  });

  it('find the largest diameter only on a phase with masks', async () => {
    const { volume } = await setup(positions);
    const query = { segmentationId: 'seg', segmentIndices: [1] };
    const found = [];
    for (const phase of ORDER) {
      volume.dimensionGroupNumber = phase;
      found.push((await getSegmentLargestBidirectional(query)).length);
    }
    expect(found).toEqual([1, 0, 1, 0, 0, 1]);
  });
});

it.each([
  ['the first slice', 0],
  ['a slice in between', 1],
])(
  'measures a phase whose mask misses %s where its masks are',
  async (_name, missing) => {
    const { volume, groups } = await setup([0, 2, 4], { missing: [missing] });
    for (const phase of ORDER) {
      volume.dimensionGroupNumber = phase;
      const expected = phase === 3 ? 'mean 300 over 128' : EXPECTED[phase];
      expect(summary(await measure('seg'))).toBe(expected);
      const viewport = pane(groups, volume, phase);
      expect(summary(await measure('seg', { viewport }))).toBe(expected);
    }
  }
);

it('lists no segments on a phase without masks', async () => {
  const { volume, groups } = await setup([0, 2, 4]);
  const viewport = pane(groups, volume);
  const list = [];
  for (const phase of ORDER) {
    volume.dimensionGroupNumber = phase;
    list.push(getUniqueSegmentIndices('seg', viewport));
  }
  expect(list).toEqual([[1], [], [1], [], [], [1]]);
});
