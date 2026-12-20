import { describe, it, expect, afterEach } from '@jest/globals';

import cache from '../src/cache/cache';
import * as volumeLoader from '../src/loaders/volumeLoader';

const metadata = {
  BitsAllocated: 16,
  BitsStored: 16,
  SamplesPerPixel: 1,
  HighBit: 15,
  PhotometricInterpretation: 'MONOCHROME2',
  PixelRepresentation: 1,
  Modality: 'CT',
  ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
  PixelSpacing: [0.7, 0.7],
  FrameOfReferenceUID: '1.2.3',
  Columns: 4,
  Rows: 3,
  voiLut: [],
};

function createLocalVolume(volumeId) {
  return volumeLoader.createLocalVolume(volumeId, {
    metadata,
    dimensions: [4, 3, 2],
    spacing: [0.7, 0.7, 2.5],
    origin: [-120.5, 40.25, -300],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    scalarData: new Int16Array(4 * 3 * 2),
  });
}

describe('cache.getImageIdsForVolumeId', () => {
  afterEach(() => {
    cache.purgeCache();
  });

  it('returns the image ids of a local volume', () => {
    const volume = createLocalVolume('localVolumeA');

    expect(volume.imageIds).toEqual([
      'localVolumeA_slice_0',
      'localVolumeA_slice_1',
    ]);
    expect(cache.getImageIdsForVolumeId('localVolumeA')).toEqual(
      volume.imageIds
    );
  });

  it('returns the image ids of a volume from a volume loader', async () => {
    const imageIds = ['fake:1', 'fake:2', 'fake:3'];
    volumeLoader.registerVolumeLoader('fakeVolume', (volumeId) => ({
      promise: Promise.resolve({ volumeId, imageIds }),
    }));

    await volumeLoader.createAndCacheVolume('fakeVolume:1', { imageIds });

    expect(cache.getImageIdsForVolumeId('fakeVolume:1')).toEqual(imageIds);
  });

  it('returns the image ids of each volume when two volumes share them', () => {
    const imageIds = ['shared:1', 'shared:2'];
    cache.putVolumeSync('volumeOne', { volumeId: 'volumeOne', imageIds });
    cache.putVolumeSync('volumeTwo', { volumeId: 'volumeTwo', imageIds });

    expect(cache.getImageIdsForVolumeId('volumeOne')).toEqual(imageIds);
    expect(cache.getImageIdsForVolumeId('volumeTwo')).toEqual(imageIds);
  });

  it('returns a copy, so a change to it does not change the volume', () => {
    const volume = createLocalVolume('localVolumeB');

    const imageIds = cache.getImageIdsForVolumeId('localVolumeB');
    imageIds.pop();

    expect(volume.imageIds).toHaveLength(2);
    expect(cache.getImageIdsForVolumeId('localVolumeB')).toHaveLength(2);
  });

  it('returns an empty array for a volume that is not cached', () => {
    expect(cache.getImageIdsForVolumeId('missingVolume')).toEqual([]);
  });

  it('returns an empty array for a volume that was removed', () => {
    createLocalVolume('localVolumeC');

    cache.removeVolumeLoadObject('localVolumeC');

    expect(cache.getImageIdsForVolumeId('localVolumeC')).toEqual([]);
  });

  it('returns an empty array for a volume without image ids', () => {
    cache.putVolumeSync('noImageIds', { volumeId: 'noImageIds' });

    expect(cache.getImageIdsForVolumeId('noImageIds')).toEqual([]);
  });
});
