import { describe, it, expect, jest } from '@jest/globals';

// When two BINARY segments overlap, the planar import stops at the first
// collision and hands the whole SEG to the overlapping path, which reads every
// frame again. Runs such a SEG through the production import path and checks
// that each segment is listed once per frame in segmentsOnFrame. Only the
// derived-labelmap image factory is stubbed, as in the other SEG suites.
jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');
  return {
    ...actual,
    imageLoader: {
      ...actual.imageLoader,
      createAndCacheDerivedLabelmapImage: (referencedImageId) => {
        const pixelData = new Uint8Array(4);
        return {
          referencedImageId,
          getPixelData: () => pixelData,
          voxelManager: {
            setAtIndex: (index, value) => (pixelData[index] = value),
            getAtIndex: (index) => pixelData[index],
            getWritableScalarData: () => pixelData,
          },
        };
      },
    },
  };
});

const { imageLoader } = require('@cornerstonejs/core');
const {
  createFromDicomSegImageId,
} = require('../src/adapters/Cornerstone3D/Segmentation/generateToolState');
const {
  BINARY_SEG_SOP_CLASS_UID,
  CT_SOP_CLASS_UID,
  sopInstanceUidForSlice,
  makeReferencedStack,
} = require('./helpers/segRoundTrip');

const SCHEME = 'segoverlap';
const SEG_IMAGE_ID = `${SCHEME}:seg-instance`;
const SLICE_COUNT = 3;

// [segmentNumber, source slice, 2 x 2 frame]. Segment 1 is read on slice 1
// before segments 1 and 2 collide on slice 2.
// prettier-ignore
const FRAMES = [
  [1, 1, [1, 1, 0, 0]],
  [1, 2, [1, 0, 0, 0]],
  [2, 2, [1, 1, 0, 0]],
];

const frameImageIds = FRAMES.map(
  (_, frameIndex) => `${SCHEME}:frame-${frameIndex + 1}`
);

function buildSegMultiframe() {
  return {
    SOPClassUID: BINARY_SEG_SOP_CLASS_UID,
    SOPInstanceUID: '1.2.826.0.1.3680043.8.498.778',
    Modality: 'SEG',
    SegmentationType: 'BINARY',
    Rows: 2,
    Columns: 2,
    NumberOfFrames: FRAMES.length,
    BitsAllocated: 1,
    BitsStored: 1,
    HighBit: 0,
    SharedFunctionalGroupsSequence: {
      PlaneOrientationSequence: {
        ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
      },
      PixelMeasuresSequence: { PixelSpacing: [1, 1], SliceThickness: 1 },
    },
    PerFrameFunctionalGroupsSequence: FRAMES.map(
      ([segmentNumber, sliceIndex]) => ({
        PlanePositionSequence: {
          ImagePositionPatient: [0, 0, sliceIndex],
        },
        DerivationImageSequence: {
          SourceImageSequence: {
            ReferencedSOPClassUID: CT_SOP_CLASS_UID,
            ReferencedSOPInstanceUID: sopInstanceUidForSlice(sliceIndex),
          },
        },
        SegmentIdentificationSequence: {
          ReferencedSegmentNumber: segmentNumber,
        },
      })
    ),
    SegmentSequence: [1, 2].map((segmentNumber) => ({
      SegmentNumber: segmentNumber,
      SegmentLabel: `Segment ${segmentNumber}`,
      SegmentAlgorithmType: 'MANUAL',
    })),
  };
}

describe('importing a BINARY SEG whose segments overlap', () => {
  it('lists each segment once per frame in segmentsOnFrame', async () => {
    const stack = makeReferencedStack(SLICE_COUNT, { rows: 2, columns: 2 });
    imageLoader.registerImageLoader(SCHEME, (imageId) => ({
      promise: Promise.resolve({
        imageId,
        getPixelData: () =>
          Uint8Array.from(FRAMES[frameImageIds.indexOf(imageId)][2]),
      }),
      cancelFn: undefined,
    }));
    const segMultiframe = buildSegMultiframe();
    const metadataProvider = {
      get: (type, imageId) =>
        type === 'instance' && imageId === SEG_IMAGE_ID
          ? segMultiframe
          : stack.metadataProvider.get(type, imageId),
    };

    const result = await createFromDicomSegImageId(
      stack.imageIds,
      SEG_IMAGE_ID,
      { metadataProvider, frameImageIds }
    );

    expect(result.overlappingSegments).toBe(true);
    expect(result.segmentsOnFrame[0]).toBeUndefined();
    expect(result.segmentsOnFrame[1]).toEqual([1]);
    expect([...result.segmentsOnFrame[2]].sort()).toEqual([1, 2]);
  });
});
