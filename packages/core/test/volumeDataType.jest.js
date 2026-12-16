jest.mock('../src/metaData', () => ({
  get: () => ({
    imageOrientationPatient: [1, 0, 0, 0, 1, 0],
    pixelSpacing: [1, 1],
    columns: 2,
    rows: 2,
  }),
}));
jest.mock('../src/cache/cache', () => ({
  __esModule: true,
  default: { getImage: () => undefined },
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

import { describe, it, expect } from '@jest/globals';
import { generateVolumePropsFromImageIds } from '../src/utilities/generateVolumePropsFromImageIds';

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
