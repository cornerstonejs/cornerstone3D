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
 * order. The frame over source slice `s` holds `valueForSlice(s)`.
 *
 * `referenceBy` is 'sop' for frames with a SourceImageSequence, or 'geometry'
 * for frames that only have their ImagePositionPatient.
 */
function buildParametricMap(frameSlices, options = {}) {
  const { referenceBy = 'sop' } = options;
  const pixelData = new Float32Array(frameSlices.length * PIXELS_PER_SLICE);

  frameSlices.forEach((sliceIndex, frameIndex) => {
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
    PerFrameFunctionalGroupsSequence: frameSlices.map((sliceIndex) => ({
      PlanePositionSequence: [{ ImagePositionPatient: [0, 0, sliceIndex] }],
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
    })),
    FloatPixelData: [pixelData.buffer],
    _meta: { TransferSyntaxUID: { Value: [EXPLICIT_VR_LITTLE_ENDIAN] } },
  };

  return datasetToPart10Buffer(dataset);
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
});
