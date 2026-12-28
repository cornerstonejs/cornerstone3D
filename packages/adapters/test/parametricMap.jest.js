import { describe, it, expect } from '@jest/globals';

import { generateToolState } from '../src/adapters/Cornerstone3D/ParametricMap';
import {
  CT_SOP_CLASS_UID,
  SERIES_INSTANCE_UID,
  FRAME_OF_REFERENCE_UID,
  sopInstanceUidForSlice,
  makeReferencedStack,
  datasetToPart10Buffer,
} from './helpers/segRoundTrip';

const PARAMETRIC_MAP_SOP_CLASS_UID = '1.2.840.10008.5.1.4.1.1.30';
const EXPLICIT_VR_LITTLE_ENDIAN = '1.2.840.10008.1.2.1';

const ROWS = 2;
const COLUMNS = 2;
const PIXELS_PER_SLICE = ROWS * COLUMNS;

/** The value every pixel of the frame over source slice `sliceIndex` holds. */
const valueForSlice = (sliceIndex) => (sliceIndex + 1) * 1.5;

/**
 * A Part 10 Parametric Map with one frame per entry of `frameSlices`, in that
 * order. The frame over source slice `s` holds `valueForSlice(s)`. `pixelsOf`
 * gives the slice whose value each frame holds instead.
 *
 * `referenceBy` is 'sop' for frames with a SourceImageSequence, 'frame' for
 * frames that reference a frame of one multiframe source instance,
 * 'instance' for frames that reference that instance with no frame number, or
 * 'geometry' for frames that only have their ImagePositionPatient.
 * `positionOffset` moves every frame along the slice axis,
 * `columnOffset(frameIndex)` moves a frame along the rows, in pixels, and
 * `frameNumberOffset` is added to every referenced frame number.
 */
function buildParametricMap(frameSlices, options = {}) {
  const {
    referenceBy = 'sop',
    positionOffset = 0,
    columnOffset = () => 0,
    frameNumberOffset = 0,
    pixelsOf = frameSlices,
  } = options;
  const pixelData = new Float32Array(frameSlices.length * PIXELS_PER_SLICE);

  pixelsOf.forEach((sliceIndex, frameIndex) => {
    pixelData.fill(
      valueForSlice(sliceIndex),
      frameIndex * PIXELS_PER_SLICE,
      (frameIndex + 1) * PIXELS_PER_SLICE
    );
  });

  const dataset = {
    SOPClassUID: PARAMETRIC_MAP_SOP_CLASS_UID,
    SOPInstanceUID: '1.2.826.0.1.3680043.8.498.777',
    Modality: 'MR',
    FrameOfReferenceUID: FRAME_OF_REFERENCE_UID,
    Rows: ROWS,
    Columns: COLUMNS,
    NumberOfFrames: frameSlices.length,
    BitsAllocated: 32,
    SamplesPerPixel: 1,
    PhotometricInterpretation: 'MONOCHROME2',
    ReferencedSeriesSequence: [{ SeriesInstanceUID: SERIES_INSTANCE_UID }],
    SharedFunctionalGroupsSequence: [
      {
        PlaneOrientationSequence: [
          { ImageOrientationPatient: [1, 0, 0, 0, 1, 0] },
        ],
        PixelMeasuresSequence: [{ PixelSpacing: [1, 1], SliceThickness: 1 }],
      },
    ],
    PerFrameFunctionalGroupsSequence: frameSlices.map((sliceIndex, i) => ({
      PlanePositionSequence: [
        {
          ImagePositionPatient: [
            columnOffset(i),
            0,
            sliceIndex + positionOffset,
          ],
        },
      ],
      ...(referenceBy === 'sop' && {
        DerivationImageSequence: [
          {
            SourceImageSequence: [
              {
                ReferencedSOPClassUID: CT_SOP_CLASS_UID,
                ReferencedSOPInstanceUID: sopInstanceUidForSlice(sliceIndex),
              },
            ],
          },
        ],
      }),
      ...(referenceBy === 'frame' && {
        DerivationImageSequence: [
          {
            SourceImageSequence: [
              {
                ReferencedSOPClassUID: CT_SOP_CLASS_UID,
                ReferencedSOPInstanceUID: sopInstanceUidForSlice(0),
                ReferencedFrameNumber: sliceIndex + 1 + frameNumberOffset,
              },
            ],
          },
        ],
      }),
      ...(referenceBy === 'instance' && {
        DerivationImageSequence: [
          {
            SourceImageSequence: [
              {
                ReferencedSOPClassUID: CT_SOP_CLASS_UID,
                ReferencedSOPInstanceUID: sopInstanceUidForSlice(0),
              },
            ],
          },
        ],
      }),
    })),
    FloatPixelData: [pixelData.buffer],
    _meta: { TransferSyntaxUID: { Value: [EXPLICIT_VR_LITTLE_ENDIAN] } },
  };

  return datasetToPart10Buffer(dataset);
}

/**
 * A source stack that is one multiframe instance, with one imageId for each
 * frame. Only the image plane module has the position of a frame.
 */
function makeMultiframeStack(frameCount) {
  const imageIds = Array.from(
    { length: frameCount },
    (_, frameIndex) =>
      `wadors:https://example.com/studies/1/series/2/instances/3/frames/${frameIndex + 1}`
  );
  const instance = {
    SOPInstanceUID: sopInstanceUidForSlice(0),
    SeriesInstanceUID: SERIES_INSTANCE_UID,
    FrameOfReferenceUID: FRAME_OF_REFERENCE_UID,
    NumberOfFrames: frameCount,
    Rows: ROWS,
    Columns: COLUMNS,
  };
  const metadataProvider = {
    get(moduleType, imageId) {
      const frameIndex = imageIds.indexOf(imageId);

      if (frameIndex === -1) {
        return undefined;
      }

      switch (moduleType) {
        case 'instance':
          return instance;
        case 'generalImageModule':
          return { sopInstanceUID: instance.SOPInstanceUID };
        case 'imagePlaneModule':
          return {
            rows: ROWS,
            columns: COLUMNS,
            rowCosines: [1, 0, 0],
            columnCosines: [0, 1, 0],
            imagePositionPatient: [0, 0, frameIndex],
          };
        default:
          return undefined;
      }
    },
  };

  return { imageIds, metadataProvider };
}

/** The value at the first pixel of each slice of the referenced stack. */
function firstPixelOfEachSlice(pixelData, sliceCount) {
  return Array.from(
    { length: sliceCount },
    (_, sliceIndex) => pixelData[sliceIndex * PIXELS_PER_SLICE]
  );
}

describe('ParametricMap.generateToolState', () => {
  const SLICE_COUNT = 3;
  const stack = () =>
    makeReferencedStack(SLICE_COUNT, { rows: ROWS, columns: COLUMNS });

  it('returns the frames in the order of the source images', async () => {
    const { imageIds, metadataProvider } = stack();
    const arrayBuffer = buildParametricMap([0, 1, 2]);

    const { pixelData } = await generateToolState(
      imageIds,
      arrayBuffer,
      metadataProvider
    );

    expect(pixelData).toBeInstanceOf(Float32Array);
    expect(firstPixelOfEachSlice(pixelData, SLICE_COUNT)).toEqual([
      1.5, 3, 4.5,
    ]);
  });

  it.each([['sop'], ['geometry']])(
    'puts each frame on the slice of its source image (%s reference)',
    async (referenceBy) => {
      const { imageIds, metadataProvider } = stack();
      // Frames stored from the last source slice to the first
      const arrayBuffer = buildParametricMap([2, 1, 0], { referenceBy });

      const { pixelData } = await generateToolState(
        imageIds,
        arrayBuffer,
        metadataProvider
      );

      expect(Array.from(pixelData)).toEqual([
        ...new Array(PIXELS_PER_SLICE).fill(1.5),
        ...new Array(PIXELS_PER_SLICE).fill(3),
        ...new Array(PIXELS_PER_SLICE).fill(4.5),
      ]);
    }
  );

  it('matches a frame whose position is within the tolerance of its source image', async () => {
    const { imageIds, metadataProvider } = stack();
    const arrayBuffer = buildParametricMap([2, 1, 0], {
      referenceBy: 'geometry',
      positionOffset: 0.0005,
    });

    const { pixelData } = await generateToolState(
      imageIds,
      arrayBuffer,
      metadataProvider
    );

    expect(firstPixelOfEachSlice(pixelData, SLICE_COUNT)).toEqual([
      1.5, 3, 4.5,
    ]);
  });

  it('puts each frame on the frame of a multiframe source image it references', async () => {
    const { imageIds, metadataProvider } = makeMultiframeStack(SLICE_COUNT);
    const arrayBuffer = buildParametricMap([2, 1, 0], { referenceBy: 'frame' });

    const { pixelData } = await generateToolState(
      imageIds,
      arrayBuffer,
      metadataProvider
    );

    expect(firstPixelOfEachSlice(pixelData, SLICE_COUNT)).toEqual([
      1.5, 3, 4.5,
    ]);
  });

  it('puts each frame on the frame of a multiframe source image at its position', async () => {
    const { imageIds, metadataProvider } = makeMultiframeStack(SLICE_COUNT);
    const arrayBuffer = buildParametricMap([2, 1, 0], {
      referenceBy: 'geometry',
    });

    const { pixelData } = await generateToolState(
      imageIds,
      arrayBuffer,
      metadataProvider
    );

    expect(firstPixelOfEachSlice(pixelData, SLICE_COUNT)).toEqual([
      1.5, 3, 4.5,
    ]);
  });

  it('puts each frame at its position when it references a multiframe source image with no frame number', async () => {
    const { imageIds, metadataProvider } = makeMultiframeStack(SLICE_COUNT);
    const arrayBuffer = buildParametricMap([2, 1, 0], {
      referenceBy: 'instance',
    });

    const { pixelData } = await generateToolState(
      imageIds,
      arrayBuffer,
      metadataProvider
    );

    expect(firstPixelOfEachSlice(pixelData, SLICE_COUNT)).toEqual([
      1.5, 3, 4.5,
    ]);
  });

  it('leaves out a frame that references a multiframe source image with no frame number and is at no source position', async () => {
    const { imageIds, metadataProvider } = makeMultiframeStack(SLICE_COUNT);
    // The frames are 10 away from the frames of the source image
    const arrayBuffer = buildParametricMap([2, 1, 0], {
      referenceBy: 'instance',
      positionOffset: 10,
    });

    const { pixelData } = await generateToolState(
      imageIds,
      arrayBuffer,
      metadataProvider
    );

    expect(firstPixelOfEachSlice(pixelData, SLICE_COUNT)).toEqual([0, 0, 0]);
  });

  it('puts a frame at its position when it references a frame that is not in the stack', async () => {
    const { imageIds, metadataProvider } = makeMultiframeStack(SLICE_COUNT);
    // One frame at the position of frame 3, which references frame 4
    const arrayBuffer = buildParametricMap([2], {
      referenceBy: 'frame',
      frameNumberOffset: 1,
    });

    const { pixelData } = await generateToolState(
      imageIds,
      arrayBuffer,
      metadataProvider
    );

    expect(firstPixelOfEachSlice(pixelData, SLICE_COUNT)).toEqual([0, 0, 4.5]);
  });

  it('leaves the slices without a frame empty', async () => {
    const { imageIds, metadataProvider } = stack();
    // A map over the last source slice only
    const arrayBuffer = buildParametricMap([2]);

    const { pixelData } = await generateToolState(
      imageIds,
      arrayBuffer,
      metadataProvider
    );

    expect(pixelData).toHaveLength(SLICE_COUNT * PIXELS_PER_SLICE);
    expect(firstPixelOfEachSlice(pixelData, SLICE_COUNT)).toEqual([0, 0, 4.5]);
  });

  it.each([['sop'], ['geometry']])(
    'leaves out a frame that is shifted within its plane (%s reference)',
    async (referenceBy) => {
      const { imageIds, metadataProvider } = stack();
      // The frame over slice 1 starts one column to the right.
      const arrayBuffer = buildParametricMap([2, 1, 0], {
        referenceBy,
        columnOffset: (frameIndex) => (frameIndex === 1 ? 1 : 0),
      });

      const { pixelData } = await generateToolState(
        imageIds,
        arrayBuffer,
        metadataProvider
      );

      expect(firstPixelOfEachSlice(pixelData, SLICE_COUNT)).toEqual([
        1.5, 0, 4.5,
      ]);
    }
  );

  it('keeps a frame that is shifted by less than half a pixel', async () => {
    const { imageIds, metadataProvider } = stack();
    const arrayBuffer = buildParametricMap([2, 1, 0], {
      columnOffset: () => 0.4,
    });

    const { pixelData } = await generateToolState(
      imageIds,
      arrayBuffer,
      metadataProvider
    );

    expect(firstPixelOfEachSlice(pixelData, SLICE_COUNT)).toEqual([
      1.5, 3, 4.5,
    ]);
  });

  it('keeps the first of two frames over one source image', async () => {
    const { imageIds, metadataProvider } = stack();
    const arrayBuffer = buildParametricMap([0, 1, 1], {
      // Slice 1 again, with the pixels of slice 2.
      pixelsOf: [0, 1, 2],
    });

    const { pixelData } = await generateToolState(
      imageIds,
      arrayBuffer,
      metadataProvider
    );

    expect(firstPixelOfEachSlice(pixelData, SLICE_COUNT)).toEqual([1.5, 3, 0]);
  });
});
