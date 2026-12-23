jest.mock('../src/metaData', () => ({
  get: () => ({
    imageOrientationPatient: [1, 0, 0, 0, 1, 0],
    pixelSpacing: [1, 1],
    columns: 2,
    rows: 2,
  }),
}));
const mockImages = new Map();
jest.mock('../src/cache/cache', () => ({
  __esModule: true,
  default: { getImage: (id) => mockImages.get(id) },
}));
let mockCanRenderFloat = true;
jest.mock('../src/init', () => ({
  canRenderFloatTextures: () => mockCanRenderFloat,
}));
jest.mock('../src/utilities/sortImageIdsAndGetSpacing', () => ({
  __esModule: true,
  default: (imageIds) => ({
    zSpacing: 1,
    origin: [0, 0, 0],
    sortedImageIds: imageIds,
  }),
}));

let mockHeader;
let mockRescale;
jest.mock('../src/utilities/makeVolumeMetadata', () => ({
  __esModule: true,
  default: () => ({
    ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
    PixelSpacing: [1, 1],
    Columns: 2,
    Rows: 2,
    PhotometricInterpretation: 'MONOCHROME2',
    ...mockHeader,
  }),
}));
jest.mock('../src/utilities/getScalingParameters', () => ({
  __esModule: true,
  default: (id) => ({
    modality: 'CT',
    ...(typeof mockRescale === 'function' ? mockRescale(id) : mockRescale),
  }),
}));

import { afterEach, describe, it, expect } from '@jest/globals';
import { generateVolumePropsFromImageIds } from '../src/utilities/generateVolumePropsFromImageIds';
import { cornerstoneStreamingDynamicImageVolumeLoader as loadDynamic } from '../src/loaders/cornerstoneStreamingDynamicImageVolumeLoader';

jest.mock('../src/cache/classes/StreamingDynamicImageVolume', () => ({
  __esModule: true,
  default: class {
    constructor(options) {
      Object.assign(this, options);
    }
  },
}));
// The images are one 3D series, or for the dynamic loader one phase each.
let mockIsDynamic = false;
jest.mock('../src/utilities/splitImageIdsBy4DTags', () => ({
  __esModule: true,
  default: (ids) => ({
    imageIdGroups: mockIsDynamic ? ids.map((id) => [id]) : [ids],
  }),
}));
jest.mock('../src/utilities/VoxelManager', () => ({
  __esModule: true,
  default: { createScalarDynamicVolumeVoxelManager: (options) => options },
}));

function dataType(
  bitsAllocated,
  bitsStored,
  pixelRepresentation,
  slope,
  intercept
) {
  mockHeader = {
    BitsAllocated: bitsAllocated,
    BitsStored: bitsStored,
    PixelRepresentation: pixelRepresentation,
  };
  mockRescale = { rescaleSlope: slope, rescaleIntercept: intercept };
  return generateVolumePropsFromImageIds(['a', 'b', 'c'], 'v').dataType;
}

describe('volume data type from the scaled stored range', () => {
  afterEach(() => {
    mockImages.clear();
    mockIsDynamic = false;
  });

  const frame = {
    dataType: 'Int16Array',
    preScale: {
      scaled: true,
      scalingParameters: { rescaleSlope: 1, rescaleIntercept: -1024 },
    },
    minPixelValue: -1024,
    maxPixelValue: 3071,
  };

  it('keeps a complete, decoded 16-bit CT in Int16 when every frame fits', () => {
    for (const id of ['a', 'b', 'c']) mockImages.set(id, frame);
    expect(dataType(16, 16, 0, 1, -1024)).toBe('Int16Array');
    expect(dataType(16, 16, 0, 0.5, -1024)).toBe('Float32Array');
  });

  it('uses all dimension groups for precision even when the middle group is cached', async () => {
    mockImages.set('b', frame);
    mockHeader = { BitsAllocated: 16, BitsStored: 16, PixelRepresentation: 0 };
    mockRescale = (id) => ({
      rescaleSlope: id === 'c' ? 0.25 : 1,
      rescaleIntercept: -1024,
    });
    mockIsDynamic = true;
    const result = await loadDynamic('dynamic', { imageIds: ['a', 'b', 'c'] })
      .promise;
    expect(result.dataType).toBe('Float32Array');
    expect(result.voxelManager.dataType).toBe('Float32Array');
  });

  it.each([
    undefined,
    { ...frame, maxPixelValue: 64511, dataType: 'Float32Array' },
    { ...frame, minPixelValue: NaN },
    { ...frame, imageQualityPending: true },
    { ...frame, imageQualityStatus: 6 },
    { ...frame, preScale: { scaled: false } },
    {
      ...frame,
      preScale: {
        scaled: true,
        scalingParameters: { rescaleSlope: 2, rescaleIntercept: -1024 },
      },
    },
  ])(
    'does not narrow on incomplete, stale or out-of-range CT data (%#)',
    (middle) => {
      mockImages.set('a', frame).set('b', middle).set('c', frame);
      expect(dataType(16, 16, 0, 1, -1024)).toBe('Float32Array');
    }
  );

  it('keeps the 16-bit types of common CT and MR', () => {
    expect(dataType(16, 12, 0, 1, -1024)).toBe('Int16Array');
    expect(dataType(16, 16, 1, 1, 0)).toBe('Int16Array');
    expect(dataType(16, 16, 1, 1, -1024)).toBe('Float32Array');
    expect(dataType(16, 16, 0, -1, 65535)).toBe('Uint16Array');
    expect(dataType(16, 12, 0, 1, 0)).toBe('Uint16Array');
    expect(dataType(8, 8, 0, 1, 0)).toBe('Uint8Array');
  });

  it.each([0, 1, 2, 3, 4, 5, 6])(
    'retains the fractional values of frame %i regardless of its position',
    (selected) => {
      mockHeader = {
        BitsAllocated: 16,
        BitsStored: 12,
        PixelRepresentation: 0,
      };
      mockRescale = (id) => ({
        rescaleSlope: Number(id) === selected ? 0.25 : 1,
        rescaleIntercept: 0,
      });
      expect(
        generateVolumePropsFromImageIds(
          ['0', '1', '2', '3', '4', '5', '6'],
          'test'
        ).dataType
      ).toBe('Float32Array');
    }
  );
  it('does not wrap a slope above 1', () => {
    expect(dataType(16, 12, 0, 10, -1024)).toBe('Float32Array');
    expect(dataType(16, 12, 0, 20, 0)).toBe('Float32Array');
    expect(dataType(8, 8, 0, 2, 0)).toBe('Uint16Array');
  });

  it('does not wrap signed or offset 8-bit data', () => {
    expect(dataType(8, 8, 0, 1, -100)).toBe('Int16Array');
    expect(dataType(8, 8, 1, 1, 0)).toBe('Int16Array');
  });

  it('uses Float32 for a non-integer rescale (#2706)', () => {
    expect(dataType(16, 12, 0, 0.001, 0)).toBe('Float32Array');
    expect(dataType(8, 8, 0, 0.5, 0)).toBe('Float32Array');
  });

  it('uses the stored range when the loader cannot apply a non-integer rescale', () => {
    mockCanRenderFloat = false;
    expect(dataType(16, 16, 0, 0.5, -100)).toBe('Uint16Array');
    mockCanRenderFloat = true;
  });
});
