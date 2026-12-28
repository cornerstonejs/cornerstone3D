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

describe('importing an overlapping BINARY SEG on a multi-frame source', () => {
  // One source instance with two frames whose imageIds differ in more than the
  // frame number. The SEG references the frames by SOP Instance UID and
  // ReferencedFrameNumber, so the reference is built from the first imageId
  // (".../frames/2?v=a") and only matches the stack imageId
  // (".../frames/2?v=b") once it is resolved against the stack.
  const SOURCE_SOP = '1.2.826.0.1.3680043.8.498.900';
  const BASE = 'wadors:https://pacs.test/studies/1/series/2/instances/3';
  const SOURCE_IDS = [`${BASE}/frames/1?v=a`, `${BASE}/frames/2?v=b`];
  const SCHEME_MF = 'segoverlapmf';
  // [segmentNumber, source frame, 2 x 2 frame]
  // prettier-ignore
  const MF_FRAMES = [
    [1, 1, [1, 1, 0, 0]],
    [1, 2, [1, 0, 0, 0]],
    [2, 2, [1, 1, 0, 0]],
  ];

  it('keeps every frame after the overlap hand-off', async () => {
    const stack = makeReferencedStack(2, { rows: 2, columns: 2 });
    const toStack = (imageId) => stack.imageIds[SOURCE_IDS.indexOf(imageId)];
    const segImageId = `${SCHEME_MF}:seg-instance`;
    const frameIds = MF_FRAMES.map((_, i) => `${SCHEME_MF}:frame-${i + 1}`);
    imageLoader.registerImageLoader(SCHEME_MF, (imageId) => ({
      promise: Promise.resolve({
        imageId,
        getPixelData: () =>
          Uint8Array.from(MF_FRAMES[frameIds.indexOf(imageId)][2]),
      }),
      cancelFn: undefined,
    }));
    const multiframe = {
      ...buildSegMultiframe(),
      NumberOfFrames: MF_FRAMES.length,
      PerFrameFunctionalGroupsSequence: MF_FRAMES.map(
        ([segmentNumber, sourceFrame]) => ({
          PlanePositionSequence: {
            ImagePositionPatient: [0, 0, sourceFrame - 1],
          },
          DerivationImageSequence: {
            SourceImageSequence: {
              ReferencedSOPClassUID: CT_SOP_CLASS_UID,
              ReferencedSOPInstanceUID: SOURCE_SOP,
              ReferencedFrameNumber: sourceFrame,
            },
          },
          SegmentIdentificationSequence: {
            ReferencedSegmentNumber: segmentNumber,
          },
        })
      ),
    };
    const metadataProvider = {
      get: (type, imageId) => {
        if (type === 'instance' && imageId === segImageId) {
          return multiframe;
        }
        const value = stack.metadataProvider.get(type, toStack(imageId));
        if (!value) {
          return value;
        }
        if (type === 'generalImageModule') {
          return { ...value, sopInstanceUID: SOURCE_SOP };
        }
        if (type === 'instance' || type === 'ImageData') {
          return { ...value, SOPInstanceUID: SOURCE_SOP, NumberOfFrames: 2 };
        }
        return value;
      },
    };

    const result = await createFromDicomSegImageId(SOURCE_IDS, segImageId, {
      metadataProvider,
      frameImageIds: frameIds,
    });

    expect(result.overlappingSegments).toBe(true);
    expect(result.segmentsOnFrame[0]).toEqual([1]);
    expect([...result.segmentsOnFrame[1]].sort()).toEqual([1, 2]);
    const layersOnFrame2 = result.labelMapImages.map((images) =>
      Array.from(
        images
          .find((image) => image.referencedImageId === SOURCE_IDS[1])
          .getPixelData()
      )
    );
    expect(layersOnFrame2).toEqual(
      expect.arrayContaining([
        [1, 0, 0, 0],
        [2, 2, 0, 0],
      ])
    );
  });
});

describe('overlap hand-off edge cases', () => {
  // Runs `frames` ([segmentNumber, source slice, 2 x 2 frame]) through the
  // import on a 3-slice stack and returns the result.
  async function importFrames(scheme, frames, options = {}) {
    const { segmentNumbers = [1, 2], hideInstanceForSlice } = options;
    const stack = makeReferencedStack(SLICE_COUNT, { rows: 2, columns: 2 });
    const segImageId = `${scheme}:seg-instance`;
    const frameIds = frames.map((_, i) => `${scheme}:frame-${i + 1}`);
    imageLoader.registerImageLoader(scheme, (imageId) => ({
      promise: Promise.resolve({
        imageId,
        getPixelData: () =>
          Uint8Array.from(frames[frameIds.indexOf(imageId)][2]),
      }),
      cancelFn: undefined,
    }));
    const multiframe = {
      ...buildSegMultiframe(),
      NumberOfFrames: frames.length,
      PerFrameFunctionalGroupsSequence: frames.map(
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
      SegmentSequence: segmentNumbers.map((segmentNumber) => ({
        SegmentNumber: segmentNumber,
        SegmentLabel: `Segment ${segmentNumber}`,
        SegmentAlgorithmType: 'MANUAL',
      })),
    };
    const metadataProvider = {
      get: (type, imageId) => {
        if (type === 'instance' && imageId === segImageId) {
          return multiframe;
        }
        if (
          type === 'instance' &&
          imageId === stack.imageIds[hideInstanceForSlice]
        ) {
          return undefined;
        }
        return stack.metadataProvider.get(type, imageId);
      },
    };

    return createFromDicomSegImageId(stack.imageIds, segImageId, {
      metadataProvider,
      frameImageIds: frameIds,
    });
  }

  it('skips a frame whose source image has no instance metadata', async () => {
    const result = await importFrames('segoverlapnometa', FRAMES, {
      hideInstanceForSlice: 1,
    });

    expect(result.overlappingSegments).toBe(true);
    expect(result.segmentsOnFrame[1]).toBeUndefined();
    expect([...result.segmentsOnFrame[2]].sort()).toEqual([1, 2]);
  });

  it('rebuilds segments whose numbers are not 1..N', async () => {
    // Segment 5 is read on slice 1 before segments 5 and 2 collide on slice 2.
    // prettier-ignore
    const frames = [
      [5, 1, [1, 1, 0, 0]],
      [5, 2, [1, 0, 0, 0]],
      [2, 2, [1, 1, 0, 0]],
    ];
    const result = await importFrames('segoverlapsparse', frames, {
      segmentNumbers: [5, 2],
    });

    expect(result.overlappingSegments).toBe(true);
    expect(result.segmentsOnFrame[1]).toEqual([5]);
    expect([...result.segmentsOnFrame[2]].sort((a, b) => a - b)).toEqual([
      2, 5,
    ]);
    const stackIds = makeReferencedStack(SLICE_COUNT).imageIds;
    const layersOnSlice2 = result.labelMapImages.map((images) =>
      Array.from(
        images
          .find((image) => image.referencedImageId === stackIds[2])
          .getPixelData()
      )
    );
    expect(layersOnSlice2).toEqual(
      expect.arrayContaining([
        [5, 0, 0, 0],
        [2, 2, 0, 0],
      ])
    );
  });
});
