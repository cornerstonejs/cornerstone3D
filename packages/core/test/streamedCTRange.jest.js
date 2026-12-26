import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import cache from '../src/cache/cache';
import StreamingImageVolume from '../src/cache/classes/StreamingImageVolume';
import StreamingDynamicImageVolume from '../src/cache/classes/StreamingDynamicImageVolume';
import {
  getVolumeDataType,
  decodedCTFitsInt16,
  getVolumeTextureDataType,
} from '../src/cache/volumeDataType';
import { ImageQualityStatus } from '../src/enums';
import * as metaData from '../src/metaData';
import VoxelManager from '../src/utilities/VoxelManager';
import { coreLog } from '../src/utilities/logger';

const metadata = {
  Modality: 'CT',
  BitsAllocated: 16,
  BitsStored: 12,
  PixelRepresentation: 0,
};
const scalingParameters = {
  rescaleSlope: 1,
  rescaleIntercept: -1024,
  modality: 'CT',
};
const provider = (type, id) => {
  if (!id?.startsWith('ct-test:')) return;
  if (type === 'modalityLutModule') return scalingParameters;
  if (type === 'generalSeriesModule') return { modality: 'CT' };
};
const ids = ['ct-test:0', 'ct-test:1', 'ct-test:2', 'ct-test:3'];
const dimensions = [2, 2, 2];

function cacheFrame(imageId, peak) {
  const Type =
    peak > 32767 ? Uint16Array : peak < -32768 ? Float32Array : Int16Array;
  const data = new Type([1, 2, 3, peak]);
  const image = {
    imageId,
    width: 2,
    height: 2,
    sizeInBytes: data.byteLength,
    dataType: Type.name,
    imageQualityStatus: ImageQualityStatus.FULL_RESOLUTION,
    minPixelValue: Math.min(1, peak),
    maxPixelValue: Math.max(3, peak),
    getPixelData: () => data,
    voxelManager: VoxelManager.createImageVoxelManager({
      width: 2,
      height: 2,
      scalarData: data,
      numberOfComponents: 1,
    }),
    preScale: { enabled: true, scaled: true, scalingParameters },
  };
  cache.putImageSync(imageId, image);
  return image;
}

function makeVolume(dynamic = false, header = metadata) {
  const imageIds = dynamic ? ids : ids.slice(0, 2);
  const imageIdGroups = [ids.slice(0, 2), ids.slice(2)];
  const dataType = getVolumeDataType(imageIds, header);
  const Volume = dynamic ? StreamingDynamicImageVolume : StreamingImageVolume;
  const volume = new Volume(
    {
      volumeId: 'test-ct',
      dimensions,
      imageIds,
      metadata: header,
      dataType,
      origin: [0, 0, 0],
      spacing: [1, 1, 1],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      numberOfComponents: 1,
      ...(dynamic && {
        imageIdGroups,
        splittingTag: 'TemporalPositionIdentifier',
        voxelManager: VoxelManager.createScalarDynamicVolumeVoxelManager({
          dimensions,
          imageIdGroups,
          dataType,
          numberOfComponents: 1,
        }),
      }),
    },
    {
      loadStatus: {
        loaded: false,
        loading: false,
        cancelled: false,
        callbacks: [],
      },
    }
  );
  // Deliver the frames by hand, with the same count as load().
  volume.totalNumFrames = imageIds.length;
  return volume;
}

let warn;
beforeEach(() => {
  metaData.addProvider(provider, 20000);
  warn = jest
    .spyOn(coreLog.getLogger('cache', 'volumeDataType'), 'warn')
    .mockImplementation(() => {});
});

afterEach(() => {
  cache.purgeCache();
  metaData.removeProvider(provider);
  jest.restoreAllMocks();
});

describe('CT data outside the range declared by the header', () => {
  it('retains the integer type without a warning for a valid 12-bit series', () => {
    const volume = makeVolume();
    const reader = volume.voxelManager;
    expect(reader.getCompleteScalarDataArray()).toHaveLength(0);
    volume.successCallback(ids[1], cacheFrame(ids[1], 3071));
    volume.successCallback(ids[0], cacheFrame(ids[0], -1024));
    expect(reader.getCompleteScalarDataArray()).toEqual(
      new Int16Array([1, 2, 3, -1024, 1, 2, 3, 3071])
    );
    expect(getVolumeTextureDataType(volume)).toBe('Int16Array');
    expect(volume.dataType).toBe('Int16Array');
    expect(warn).not.toHaveBeenCalled();
    volume.destroy();
  });

  it.each([false, true])(
    'uses decoded values even before load (all frames cached %s)',
    (complete) => {
      cacheFrame(ids[1], 38976);
      if (complete) cacheFrame(ids[0], 1024);
      const volume = makeVolume();
      expect(volume.dataType).toBe('Float32Array');
      expect(getVolumeTextureDataType(volume)).toBe('Float32Array');
      expect(volume.voxelManager.getCompleteScalarDataArray()[7]).toBe(38976);
      expect(warn).toHaveBeenCalledTimes(1);
      volume.destroy();
    }
  );

  it.each([38976, -33792])(
    'preserves %i on late delivery and keeps existing voxel readers valid',
    (peak) => {
      const volume = makeVolume();
      const reader = volume.voxelManager;
      volume.successCallback(ids[0], cacheFrame(ids[0], 3071));
      const before = reader.getCompleteScalarDataArray();
      expect(before).toBeInstanceOf(Int16Array);
      expect(volume.dataType).toBe('Int16Array');
      volume.successCallback(ids[1], cacheFrame(ids[1], peak));
      expect(volume.voxelManager).toBe(reader);
      expect(volume.dataType).toBe('Float32Array');
      expect(getVolumeTextureDataType(volume)).toBe('Float32Array');
      expect(reader.getConstructor()).toBe(Float32Array);
      expect(reader.getAtIndex(7)).toBe(peak);
      expect(reader.getCompleteScalarDataArray()).toBeInstanceOf(Float32Array);
      expect(reader.getCompleteScalarDataArray()[7]).toBe(peak);
      expect(before[7]).toBe(0);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/Int16Array.*Float32Array/)
      );
      reader.setAtIndex(0, 0.25);
      expect(reader.getCompleteScalarDataArray()[0]).toBe(0.25);
      volume.destroy();
    }
  );

  it('widens all dimension groups when an inactive phase overflows', () => {
    const volume = makeVolume(true);
    const reader = volume.voxelManager;
    const first = reader.getDimensionGroupVoxelManager(1);
    const second = reader.getDimensionGroupVoxelManager(2);
    for (const [index, id] of ids.entries()) {
      volume.successCallback(id, cacheFrame(id, index >= 2 ? 38976 : 1024));
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(volume.dimensionGroupNumber).toBe(1);
    expect(volume.dataType).toBe('Float32Array');
    expect(getVolumeTextureDataType(volume)).toBe('Float32Array');
    expect(first.getCompleteScalarDataArray()).toBeInstanceOf(Float32Array);
    expect(first.getCompleteScalarDataArray()[7]).toBe(1024);
    expect(second.getCompleteScalarDataArray()[7]).toBe(38976);
    expect(reader.getDimensionGroupScalarData(2)).toBeInstanceOf(Float32Array);
    volume.destroy();
  });
});

describe('progressive 16 bit CT', () => {
  const header = { ...metadata, BitsStored: 16 };
  it.each([ImageQualityStatus.LOSSY, ImageQualityStatus.SUBRESOLUTION])(
    'uploads only the arriving frame at quality %i until the final range is known',
    (quality) => {
      const frame = cacheFrame(ids[0], 400);
      frame.imageQualityStatus = quality;
      frame.imageQualityPending = true;
      const volume = makeVolume(false, header);
      expect(volume.dataType).toBe('Float32Array');
      const texture = volume.getFullResolutionTexture();
      expect(texture).toBeDefined();
      const all = jest.spyOn(volume, 'markAllTexturesDirty');
      const single = jest.spyOn(volume, 'markFrameTexturesDirty');
      expect(getVolumeTextureDataType(volume)).toBe('Int16Array');
      volume.successCallback(ids[0], frame);
      expect(getVolumeTextureDataType(volume)).toBe('Int16Array');
      volume.successCallback(ids[1], cacheFrame(ids[1], 500));
      expect(decodedCTFitsInt16(ids.slice(0, 2))).toBe(false);
      frame.imageQualityStatus = ImageQualityStatus.FULL_RESOLUTION;
      expect(decodedCTFitsInt16(ids.slice(0, 2))).toBe(false);
      frame.imageQualityPending = false;
      volume.successCallback(ids[0], frame);
      expect(decodedCTFitsInt16(ids.slice(0, 2))).toBe(true);
      expect(volume.getFullResolutionTexture()).toBe(texture);
      expect(getVolumeTextureDataType(volume)).toBe('Int16Array');
      expect(all).not.toHaveBeenCalled();
      expect(single).toHaveBeenCalledTimes(3);
      volume.destroy();
    }
  );
  it.each([
    { maxPixelValue: 38976, dataType: 'Uint16Array' },
    { maxPixelValue: 9.5, dataType: 'Float32Array' },
    { maxPixelValue: 20, dataType: 'Float32Array' },
    { preScale: { scaled: false } },
  ])(
    'widens on an unsafe interim frame and compacts only at full quality ($maxPixelValue, $dataType)',
    (change) => {
      const volume = makeVolume(false, header);
      volume.getFullResolutionTexture();
      const all = jest.spyOn(volume, 'markAllTexturesDirty');
      const frame = cacheFrame(ids[0], 20);
      volume.successCallback(ids[0], {
        ...frame,
        ...change,
        imageQualityStatus: ImageQualityStatus.LOSSY,
        imageQualityPending: true,
      });
      expect(getVolumeTextureDataType(volume)).toBe('Float32Array');
      expect(all).toHaveBeenCalledTimes(1);
      volume.successCallback(ids[0], frame);
      expect(getVolumeTextureDataType(volume)).toBe('Float32Array');
      volume.successCallback(ids[1], cacheFrame(ids[1], 500));
      expect(getVolumeTextureDataType(volume)).toBe('Int16Array');
      expect(all).toHaveBeenCalledTimes(2);
      volume.destroy();
    }
  );
  it('keeps the wider texture for an outlier in an inactive phase', () => {
    const volume = makeVolume(true, header);
    expect(getVolumeTextureDataType(volume)).toBe('Int16Array');
    for (const [n, id] of ids.entries())
      volume.successCallback(id, cacheFrame(id, n === 3 ? 38976 : 1024));
    expect(getVolumeTextureDataType(volume)).toBe('Float32Array');
    expect(volume.voxelManager.getDimensionGroupScalarData(2)[7]).toBe(38976);
    volume.destroy();
  });
});
