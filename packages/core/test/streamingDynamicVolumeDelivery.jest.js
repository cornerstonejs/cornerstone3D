import { afterEach, describe, expect, it, jest } from '@jest/globals';
import StreamingDynamicImageVolume from '../src/cache/classes/StreamingDynamicImageVolume';
import { ImageQualityStatus } from '../src/enums';
import imageLoadPoolManager from '../src/requestPool/imageLoadPoolManager';
import VoxelManager from '../src/utilities/VoxelManager';

// Use a different depth and number of groups. Equal counts mask a modulo
// error that leaves whole slices of a dynamic overlay undelivered.
function createVolume(depth = 5, groups = 3) {
  const dimensions = [2, 2, depth];
  const imageIdGroups = Array.from({ length: groups }, (_, group) =>
    Array.from({ length: depth }, (_, k) => 'dynamic:' + group + '-' + k)
  );
  const imageIds = imageIdGroups.flat();
  const volume = new StreamingDynamicImageVolume(
    {
      volumeId: 'dynamic-delivery',
      metadata: { Modality: 'PT', FrameOfReferenceUID: 'dynamic-for' },
      dimensions,
      spacing: [1, 1, 1],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      dataType: 'Float32Array',
      imageIds,
      imageIdGroups,
      splittingTag: 'TemporalPositionIdentifier',
      voxelManager: VoxelManager.createScalarDynamicVolumeVoxelManager({
        dimensions,
        imageIdGroups,
        dimensionGroupNumber: 1,
        numberOfComponents: 1,
        dataType: 'Float32Array',
      }),
      numberOfComponents: 1,
    },
    {
      imageIds,
      loadStatus: {
        loaded: false,
        loading: false,
        cancelled: false,
        callbacks: [],
      },
    }
  );
  volume.totalNumFrames = imageIds.length;

  function deliver(group, slice) {
    const imageId = imageIdGroups[group - 1][slice];
    volume.updateTextureAndTriggerEvents(
      volume.getImageIdIndex(imageId),
      imageId,
      ImageQualityStatus.FULL_RESOLUTION
    );
  }
  return { volume, imageIdGroups, deliver };
}

afterEach(() => jest.restoreAllMocks());

describe('streaming dynamic volume delivery', () => {
  it.each([
    [5, 3],
    [2, 4],
    [235, 40],
    [1, 1],
  ])(
    'has %i spatial frames per group throughout the load of %i groups',
    (depth, groups) => {
      const { volume } = createVolume(depth, groups);
      expect(volume.numFrames).toBe(depth);
      volume.modified();
      expect(volume.numFrames).toBe(depth);
      volume.dimensionGroupNumber = groups;
      expect(volume.numFrames).toBe(depth);
      expect(volume.flatImageIdIndexToImageIdIndex(depth * groups - 1)).toBe(
        depth - 1
      );
      expect(
        volume.flatImageIdIndexToDimensionGroupNumber(depth * groups - 1)
      ).toBe(groups);
    }
  );

  it('records the full spatial extent of only the shown group, including cached frames on a switch', () => {
    const { volume, deliver } = createVolume();
    volume.modified();
    expect(volume.getVoxelQuality().missing).toBe(20);
    deliver(2, 4);
    expect(volume.getVoxelQuality().missing).toBe(20);
    for (let slice = 0; slice < 5; slice++) {
      deliver(1, slice);
    }
    expect(volume.getVoxelQuality().missing).toBe(0);
    volume.dimensionGroupNumber = 2;
    expect(volume.getVoxelQuality().missing).toBe(16);
    for (let slice = 0; slice < 4; slice++) {
      deliver(2, slice);
    }
    expect(volume.getVoxelQuality().missing).toBe(0);
    volume.dimensionGroupNumber = 3;
    expect(volume.getVoxelQuality().missing).toBe(20);
    volume.dimensionGroupNumber = 1;
    expect(volume.getVoxelQuality().missing).toBe(0);
  });

  it('queues the displayed group before its neighbours with the original flat indices', async () => {
    const { volume, imageIdGroups } = createVolume();
    volume.dimensionGroupNumber = 2;
    const queued = [];
    jest.spyOn(volume, 'getLoaderImageOptions').mockReturnValue({});
    jest.spyOn(volume, 'callLoadImage').mockImplementation((imageId, index) => {
      queued.push([imageId, index]);
    });
    jest
      .spyOn(imageLoadPoolManager, 'addRequest')
      .mockImplementation((run) => run());
    await volume.loadImages();
    const [left, current, right] = imageIdGroups;
    expect(queued).toEqual(
      [...current, ...left, ...right].map((id) => [
        id,
        volume.imageIds.indexOf(id),
      ])
    );
  });
});
