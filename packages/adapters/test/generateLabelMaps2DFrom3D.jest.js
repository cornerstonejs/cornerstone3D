import { describe, it, expect, jest } from '@jest/globals';

// Only the derived labelmap image factory is stubbed, as in
// segRealDerivationRoundTrip.jest.js: the source images are not loaded here.
jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');
  return {
    ...actual,
    imageLoader: {
      ...actual.imageLoader,
      createAndCacheDerivedLabelmapImage: (referencedImageId) => {
        const pixelData = new Uint16Array(16);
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

const {
  generateLabelMaps2DFrom3D,
} = require('../src/adapters/Cornerstone3D/Segmentation/generateLabelMaps2DFrom3D');
const {
  generateSegmentation,
} = require('../src/adapters/Cornerstone3D/Segmentation/generateSegmentation');
const {
  createFromDICOMSegBuffer,
} = require('../src/adapters/Cornerstone3D/Segmentation/generateToolState');
const {
  LABELMAP_SEG_SOP_CLASS_UID,
  ROWS,
  COLUMNS,
  PIXELS_PER_SLICE,
  sopInstanceUidForSlice,
  makeReferencedStack,
  firstItem,
  getFrameSourceReference,
  datasetToPart10Buffer,
} = require('./helpers/segRoundTrip');

const SLICE_COUNT = 3;

// prettier-ignore
const SHAPE_A = [
  1, 1, 0, 0,
  1, 0, 0, 0,
  0, 0, 0, 0,
  0, 0, 0, 0,
];
// prettier-ignore
const SHAPE_B = [
  0, 0, 0, 0,
  0, 0, 0, 0,
  0, 0, 0, 2,
  0, 0, 2, 2,
];

/**
 * A labelmap volume in the shape generateLabelMaps2DFrom3D reads:
 * `scalarData` holds the slices in volume order (slice k at k * Rows * Columns)
 * and `dimensions` is [columns, rows, slices].
 */
function makeLabelmapVolume(pixelsBySlice) {
  const scalarData = new Uint8Array(PIXELS_PER_SLICE * SLICE_COUNT);
  Object.entries(pixelsBySlice).forEach(([slice, pixels]) => {
    scalarData.set(pixels, Number(slice) * PIXELS_PER_SLICE);
  });
  return { scalarData, dimensions: [COLUMNS, ROWS, SLICE_COUNT] };
}

function segmentMetadata(segmentIndex) {
  return {
    SegmentNumber: String(segmentIndex),
    SegmentLabel: `Segment ${segmentIndex}`,
    SegmentAlgorithmType: 'MANUAL',
    SegmentAlgorithmName: 'Test',
    SegmentedPropertyCategoryCodeSequence: {
      CodeValue: 'T-D0050',
      CodingSchemeDesignator: 'SRT',
      CodeMeaning: 'Tissue',
    },
    SegmentedPropertyTypeCodeSequence: {
      CodeValue: 'T-D0050',
      CodingSchemeDesignator: 'SRT',
      CodeMeaning: 'Tissue',
    },
  };
}

function toLabelmap3D(volume) {
  const labelmap3D = generateLabelMaps2DFrom3D(volume);
  labelmap3D.metadata = [];
  labelmap3D.segmentsOnLabelmap.forEach((segmentIndex) => {
    labelmap3D.metadata[segmentIndex] = segmentMetadata(segmentIndex);
  });
  return labelmap3D;
}

/** The source SOP Instance UID and position of each SEG frame, in frame order. */
function frameSources(dataset) {
  return dataset.PerFrameFunctionalGroupsSequence.map((group) => ({
    sop: getFrameSourceReference(group)?.ReferencedSOPInstanceUID,
    position: firstItem(group.PlanePositionSequence)?.ImagePositionPatient?.map(
      Number
    ),
  }));
}

/** Writes the SEG to Part 10, loads it on the stack and returns each slice. */
async function readBackSlices(stack, dataset) {
  const result = await createFromDICOMSegBuffer(
    stack.imageIds,
    datasetToPart10Buffer(dataset),
    { metadataProvider: stack.metadataProvider }
  );
  const bySourceId = new Map(
    result.labelMapImages
      .flat()
      .map((image) => [image.referencedImageId, image])
  );
  return stack.imageIds.map((imageId) =>
    Array.from(bySourceId.get(imageId).getPixelData())
  );
}

const EMPTY_SLICE = new Array(PIXELS_PER_SLICE).fill(0);

describe('generateLabelMaps2DFrom3D', () => {
  it('puts each volume slice at the same index in labelmaps2D', () => {
    const labelmap3D = generateLabelMaps2DFrom3D(
      makeLabelmapVolume({ 0: SHAPE_A, 2: SHAPE_B })
    );

    expect(labelmap3D.labelmaps2D).toHaveLength(SLICE_COUNT);
    expect(Array.from(labelmap3D.labelmaps2D[0].pixelData)).toEqual(SHAPE_A);
    expect(labelmap3D.labelmaps2D[0].segmentsOnLabelmap).toEqual([1]);
    expect(labelmap3D.labelmaps2D[1]).toBeUndefined();
    expect(Array.from(labelmap3D.labelmaps2D[2].pixelData)).toEqual(SHAPE_B);
    expect(labelmap3D.labelmaps2D[2].segmentsOnLabelmap).toEqual([2]);
  });

  it('resets byte labels at each slice, including label 255', () => {
    const { labelmaps2D, segmentsOnLabelmap } = generateLabelMaps2DFrom3D({
      dimensions: [2, 2, 2],
      scalarData: new Uint8Array([255, 2, 255, 0, 2, 255, 0, 2]),
    });

    expect(labelmaps2D[0].segmentsOnLabelmap).toEqual([255, 2]);
    expect(labelmaps2D[1].segmentsOnLabelmap).toEqual([2, 255]);
    expect(segmentsOnLabelmap).toEqual([255, 2]);
  });

  it('lists nonzero labels once in first-seen order per slice and volume', () => {
    const { labelmaps2D, segmentsOnLabelmap } = generateLabelMaps2DFrom3D({
      dimensions: [3, 2, 2],
      scalarData: new Uint16Array([
        300, 300, 0, 3, 300, 3, 3, 0, 44, 300, 44, 0,
      ]),
    });

    expect(labelmaps2D[0].segmentsOnLabelmap).toEqual([300, 3]);
    expect(labelmaps2D[1].segmentsOnLabelmap).toEqual([3, 44, 300]);
    expect(segmentsOnLabelmap).toEqual([300, 3, 44]);
  });

  it('keeps the slice index of a volume with one painted slice', () => {
    const labelmap3D = generateLabelMaps2DFrom3D(
      makeLabelmapVolume({ 0: SHAPE_A })
    );

    expect(Array.from(labelmap3D.labelmaps2D[0].pixelData)).toEqual(SHAPE_A);
    expect(labelmap3D.labelmaps2D[2]).toBeUndefined();
  });

  it('gives a labelmap of the middle slice of an odd stack its own index (guard)', () => {
    const labelmap3D = generateLabelMaps2DFrom3D(
      makeLabelmapVolume({ 1: SHAPE_A })
    );

    expect(Array.from(labelmap3D.labelmaps2D[1].pixelData)).toEqual(SHAPE_A);
    expect(labelmap3D.segmentsOnLabelmap).toEqual([1]);
  });

  it('gives an empty volume no labelmaps (guard)', () => {
    const labelmap3D = generateLabelMaps2DFrom3D(makeLabelmapVolume({}));

    expect(labelmap3D.labelmaps2D.filter(Boolean)).toHaveLength(0);
    expect(labelmap3D.segmentsOnLabelmap).toEqual([]);
  });

  describe.each([
    ['ascending z', (slice) => [-120.5, 33.25, -40 + 2.5 * slice]],
    ['descending z', (slice) => [-120.5, 33.25, 60 - 2.5 * slice]],
  ])(
    'with generateSegmentation and the images in volume order (%s)',
    (_, positionForSlice) => {
      const stack = makeReferencedStack(SLICE_COUNT, {
        positionForSlice,
        pixelSpacingForSlice: () => [0.7, 0.7],
        sliceThicknessForSlice: () => 2.5,
      });

      it('writes each BINARY frame on the source image of its volume slice', () => {
        const labelmap3D = toLabelmap3D(
          makeLabelmapVolume({ 0: SHAPE_A, 2: SHAPE_B })
        );

        const { dataset } = generateSegmentation(
          stack.images,
          labelmap3D,
          stack.metadataProvider
        );

        expect(frameSources(dataset)).toEqual([
          { sop: sopInstanceUidForSlice(0), position: positionForSlice(0) },
          { sop: sopInstanceUidForSlice(2), position: positionForSlice(2) },
        ]);
      });

      it('writes each LABELMAP frame on the source image of its volume slice', async () => {
        const labelmap3D = toLabelmap3D(
          makeLabelmapVolume({ 0: SHAPE_A, 2: SHAPE_B })
        );

        const { dataset } = generateSegmentation(
          stack.images,
          labelmap3D,
          stack.metadataProvider,
          { sopClassUID: LABELMAP_SEG_SOP_CLASS_UID }
        );

        expect(await readBackSlices(stack, dataset)).toEqual([
          SHAPE_A,
          EMPTY_SLICE,
          SHAPE_B,
        ]);
      });

      it('loads a BINARY export back onto the slices it was painted on', async () => {
        const labelmap3D = toLabelmap3D(
          makeLabelmapVolume({ 0: SHAPE_A, 2: SHAPE_B })
        );

        const { dataset } = generateSegmentation(
          stack.images,
          labelmap3D,
          stack.metadataProvider
        );

        expect(await readBackSlices(stack, dataset)).toEqual([
          SHAPE_A,
          EMPTY_SLICE,
          SHAPE_B,
        ]);
      });
    }
  );
});
