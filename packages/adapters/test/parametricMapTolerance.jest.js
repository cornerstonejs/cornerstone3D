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
const FRAME = [1.5, 2.5, 3.5, 4.5];

/**
 * A Part 10 Parametric Map with one frame over the only slice of the source
 * stack, with the given ImageOrientationPatient.
 */
function buildParametricMap(imageOrientationPatient) {
  const dataset = {
    SOPClassUID: PARAMETRIC_MAP_SOP_CLASS_UID,
    SOPInstanceUID: '1.2.826.0.1.3680043.8.498.777',
    Modality: 'MR',
    FrameOfReferenceUID: FRAME_OF_REFERENCE_UID,
    Rows: ROWS,
    Columns: COLUMNS,
    NumberOfFrames: 1,
    BitsAllocated: 32,
    SamplesPerPixel: 1,
    PhotometricInterpretation: 'MONOCHROME2',
    ReferencedSeriesSequence: [{ SeriesInstanceUID: SERIES_INSTANCE_UID }],
    SharedFunctionalGroupsSequence: [
      {
        PlaneOrientationSequence: [
          { ImageOrientationPatient: imageOrientationPatient },
        ],
        PixelMeasuresSequence: [{ PixelSpacing: [1, 1], SliceThickness: 1 }],
      },
    ],
    PerFrameFunctionalGroupsSequence: [
      {
        PlanePositionSequence: [{ ImagePositionPatient: [0, 0, 0] }],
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
      },
    ],
    FloatPixelData: [Float32Array.from(FRAME).buffer],
    _meta: { TransferSyntaxUID: { Value: [EXPLICIT_VR_LITTLE_ENDIAN] } },
  };

  return datasetToPart10Buffer(dataset);
}

describe('Cornerstone3D ParametricMap.generateToolState tolerance', () => {
  const stack = () => makeReferencedStack(1, { rows: ROWS, columns: COLUMNS });

  it('reads a map whose orientation is within the default tolerance of the source', async () => {
    const { imageIds, metadataProvider } = stack();
    // The source images have [1, 0, 0, 0, 1, 0]
    const arrayBuffer = buildParametricMap([1, 0.000001, 0, 0, 1, 0]);

    const { pixelData } = await generateToolState(
      imageIds,
      arrayBuffer,
      metadataProvider
    );

    expect(Array.from(pixelData)).toEqual(FRAME);
  });

  it('uses the tolerance argument and not skipOverlapping', async () => {
    const { imageIds, metadataProvider } = stack();
    // A sagittal map over an axial source
    const arrayBuffer = buildParametricMap([0, 1, 0, 0, 0, -1]);

    await expect(
      generateToolState(imageIds, arrayBuffer, metadataProvider, true)
    ).rejects.toThrow('not yet supported');

    const outOfTolerance = buildParametricMap([1, 0.01, 0, 0, 1, 0]);

    await expect(
      generateToolState(imageIds, outOfTolerance, metadataProvider, false, 0.1)
    ).resolves.toBeDefined();
  });
});
