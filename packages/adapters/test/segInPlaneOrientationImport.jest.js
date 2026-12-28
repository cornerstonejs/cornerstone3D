import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  it,
  expect,
} from '@jest/globals';
import { cache, eventTarget, imageLoader, metaData } from '@cornerstonejs/core';
const { default: Events } = require('../src/adapters/enums/Events');
const {
  createFromDicomSegImageId,
} = require('../src/adapters/Cornerstone3D/Segmentation/generateToolState');
const {
  LABELMAP_SEG_SOP_CLASS_UID,
  BINARY_SEG_SOP_CLASS_UID,
  CT_SOP_CLASS_UID,
  SERIES_INSTANCE_UID,
  FRAME_OF_REFERENCE_UID,
  IN_PLANE_ORIENTATIONS,
  sampleSegFrame,
  sopInstanceUidForSlice,
  makeReferencedStack,
} = require('./helpers/segRoundTrip');

// Non-square, so that a SEG rotated by 90 degrees has Rows and Columns swapped
// relative to the source.
const ROWS = 2;
const COLUMNS = 3;
const SLICE_COUNT = 2;
const TARGET_SLICE = 1;
const stack = makeReferencedStack(SLICE_COUNT, {
  rows: ROWS,
  columns: COLUMNS,
});

beforeAll(() => metaData.addProvider(stack.metadataProvider.get, 1e5));
afterAll(() => metaData.removeProvider(stack.metadataProvider.get));
afterEach(() => cache.purgeCache());

// The segmentation as it should appear on the source grid. No in-plane
// rotation or flip maps it onto itself.
// prettier-ignore
const EXPECTED_LABELS = [
  1, 2, 0,
  0, 0, 3,
];

/**
 * Samples `labels` onto a SEG frame on the target slice, with the given row
 * and column cosines and the given bit depth.
 */
function makeSegFrame(segRow, segColumn, labels, bitsAllocated) {
  const { rows, columns, values, origin } = sampleSegFrame(
    ROWS,
    COLUMNS,
    (i, j) => labels[i * COLUMNS + j],
    segRow,
    segColumn
  );
  origin[2] = TARGET_SLICE;

  const LabelsArray = bitsAllocated === 16 ? Uint16Array : Uint8Array;

  return {
    rows,
    columns,
    labels: LabelsArray.from(values),
    imagePositionPatient: origin,
  };
}

/**
 * A naturalized SEG instance with the frame in the given orientation: one
 * frame for a LABELMAP SEG, or one frame per segment for a BINARY SEG.
 *
 * `referenceBy` is 'sop' for a frame with a SourceImageSequence, or
 * 'geometry' for a frame that only has its ImagePositionPatient.
 */
function buildSeg(
  segmentationType,
  segRow,
  segColumn,
  referenceBy,
  labels,
  bitsAllocated
) {
  const frame = makeSegFrame(segRow, segColumn, labels, bitsAllocated);
  const isLabelmap = segmentationType === 'LABELMAP';
  const sourceReference =
    referenceBy === 'sop'
      ? {
          DerivationImageSequence: {
            SourceImageSequence: {
              ReferencedSOPClassUID: CT_SOP_CLASS_UID,
              ReferencedSOPInstanceUID: sopInstanceUidForSlice(TARGET_SLICE),
            },
          },
        }
      : {};
  const segmentNumbers = [...new Set(labels.filter((label) => label !== 0))];
  const framePixels = isLabelmap
    ? [frame.labels]
    : segmentNumbers.map((segmentNumber) =>
        Uint8Array.from(frame.labels, (label) =>
          label === segmentNumber ? 1 : 0
        )
      );

  const multiframe = {
    SOPClassUID: isLabelmap
      ? LABELMAP_SEG_SOP_CLASS_UID
      : BINARY_SEG_SOP_CLASS_UID,
    SOPInstanceUID: '1.2.826.0.1.3680043.8.498.888',
    Modality: 'SEG',
    SegmentationType: segmentationType,
    Rows: frame.rows,
    Columns: frame.columns,
    NumberOfFrames: framePixels.length,
    BitsAllocated: isLabelmap ? bitsAllocated : 1,
    BitsStored: isLabelmap ? bitsAllocated : 1,
    HighBit: isLabelmap ? bitsAllocated - 1 : 0,
    FrameOfReferenceUID: FRAME_OF_REFERENCE_UID,
    ReferencedSeriesSequence: { SeriesInstanceUID: SERIES_INSTANCE_UID },
    SharedFunctionalGroupsSequence: {
      PlaneOrientationSequence: {
        ImageOrientationPatient: [...segRow, ...segColumn],
      },
      PixelMeasuresSequence: { PixelSpacing: [1, 1], SliceThickness: 1 },
    },
    PerFrameFunctionalGroupsSequence: framePixels.map((_, frameIndex) => ({
      PlanePositionSequence: [
        { ImagePositionPatient: frame.imagePositionPatient },
      ],
      ...sourceReference,
      ...(isLabelmap
        ? {}
        : {
            SegmentIdentificationSequence: {
              ReferencedSegmentNumber: segmentNumbers[frameIndex],
            },
          }),
    })),
    SegmentSequence: segmentNumbers.map((segmentNumber) => ({
      SegmentNumber: segmentNumber,
      SegmentLabel: `Segment ${segmentNumber}`,
      SegmentAlgorithmType: 'MANUAL',
    })),
  };

  return { multiframe, framePixels };
}

let schemeCount = 0;

async function importSeg(
  segmentationType,
  segRow,
  segColumn,
  referenceBy,
  { uid, labels = EXPECTED_LABELS, bitsAllocated = 8, overlap = false } = {}
) {
  const { multiframe, framePixels } = buildSeg(
    segmentationType,
    segRow,
    segColumn,
    referenceBy,
    labels,
    bitsAllocated
  );

  if (overlap) {
    framePixels[1][0] = 1;
  }
  if (uid) multiframe.SOPInstanceUID = uid;
  // A fresh scheme per import keeps frame imageIds out of each other's cache.
  const scheme = `seginplane${++schemeCount}`;
  const segImageId = `${scheme}:seg-instance`;
  const frameImageIds = framePixels.map(
    (_, frameIndex) => `${scheme}:frame-${frameIndex + 1}`
  );
  imageLoader.registerImageLoader(scheme, (imageId) => ({
    promise: Promise.resolve({
      imageId,
      getPixelData: () => framePixels[frameImageIds.indexOf(imageId)],
    }),
    cancelFn: undefined,
  }));

  const metadataProvider = {
    get: (type, imageId) =>
      type === 'instance' && imageId === segImageId
        ? multiframe
        : stack.metadataProvider.get(type, imageId),
  };

  const result = await createFromDicomSegImageId(stack.imageIds, segImageId, {
    metadataProvider,
    frameImageIds,
  });

  const labelmapImagesBySourceId = new Map(
    result.labelMapImages
      .flat()
      .map((image) => [image.referencedImageId, image])
  );
  const pixelsForSlice = (sliceIndex) =>
    Array.from(
      labelmapImagesBySourceId.get(stack.imageIds[sliceIndex]).getPixelData()
    );
  const mask = labelmapImagesBySourceId.get(stack.imageIds[TARGET_SLICE]);
  return Object.assign(pixelsForSlice, {
    centroids: result.centroids,
    pixels: mask.getPixelData(),
    layers: result.labelMapImages.map((images) =>
      Array.from(images[TARGET_SLICE].getPixelData())
    ),
    segments: result.segmentsOnFrame[TARGET_SLICE],
  });
}

it('reports the final progress of both concurrent reads with the right SOP', async () => {
  const [, row, column] = IN_PLANE_ORIENTATIONS[0];
  const completed = [];
  const observed = ({ detail }) => {
    if (detail.percentComplete === 100) completed.push(detail.SOPInstanceUID);
  };
  eventTarget.addEventListener(Events.SEGMENTATION_LOAD_PROGRESS, observed);
  try {
    await Promise.all([
      importSeg('BINARY', row, column, 'sop', { uid: '1.21' }),
      importSeg('LABELMAP', row, column, 'sop', { uid: '1.22' }),
    ]);
    expect(completed.sort()).toEqual(['1.21', '1.22']);
  } finally {
    eventTarget.removeEventListener(
      Events.SEGMENTATION_LOAD_PROGRESS,
      observed
    );
  }
});

describe.each([
  ['LABELMAP', 'sop'],
  ['BINARY', 'sop'],
  ['LABELMAP', 'geometry'],
])(
  'importing a %s SEG referenced by %s on a non-square source',
  (segmentationType, referenceBy) => {
    it.each(IN_PLANE_ORIENTATIONS)(
      '%s SEG is placed on the source grid',
      async (_, segRow, segColumn) => {
        const pixelsForSlice = await importSeg(
          segmentationType,
          segRow,
          segColumn,
          referenceBy
        );

        expect(pixelsForSlice(TARGET_SLICE)).toEqual(EXPECTED_LABELS);
        expect(pixelsForSlice(0)).toEqual(new Array(ROWS * COLUMNS).fill(0));
        // Each segment is one voxel, so its centre is that voxel.
        for (const segment of [1, 2, 3]) {
          const index = EXPECTED_LABELS.indexOf(segment);
          const voxel = {
            x: index % COLUMNS,
            y: Math.floor(index / COLUMNS),
            z: TARGET_SLICE,
          };
          expect(pixelsForSlice.centroids.get(segment)).toEqual({
            image: voxel,
            world: voxel,
            count: 1,
          });
        }
      }
    );
  }
);

it.each([
  [255, Uint8Array],
  [256, Uint16Array],
])(
  'keeps BINARY segment %i distinct from background',
  async (segment, ArrayType) => {
    const [, row, column] = IN_PLANE_ORIENTATIONS[0];
    const labels = [segment, 1, 0, 0, 0, 0];
    const read = await importSeg('BINARY', row, column, 'sop', {
      labels,
      bitsAllocated: 16,
    });
    expect(read.pixels).toBeInstanceOf(ArrayType);
    expect(read(TARGET_SLICE)).toEqual(labels);
    expect(read.segments).toContain(segment);
    expect(read.centroids.get(segment).count).toBe(1);
  }
);

it('keeps wide BINARY labels both in a separate layer and when merged', async () => {
  const [, row, column] = IN_PLANE_ORIENTATIONS[0];
  const read = await importSeg('BINARY', row, column, 'sop', {
    labels: [1, 256, 300, 0, 0, 0],
    bitsAllocated: 16,
    overlap: true,
  });

  expect(read.layers).toHaveLength(2);
  expect(read.layers).toEqual(
    expect.arrayContaining([
      [1, 0, 300, 0, 0, 0],
      [256, 256, 0, 0, 0, 0],
    ])
  );
  expect(read.centroids.get(256).count).toBe(2);
  expect(read.centroids.get(300).count).toBe(1);
});

// Labels above 255 need 16 bits. The import must not narrow a frame when it
// turns it into the orientation of the source.
// prettier-ignore
const EXPECTED_LABELS_16_BIT = [
  300, 513, 0,
  0,   0,   777,
];

describe('importing a 16-bit LABELMAP SEG into cached mask images', () => {
  it.each(IN_PLANE_ORIENTATIONS)(
    '%s SEG keeps labels above 255',
    async (_, segRow, segColumn) => {
      const pixelsForSlice = await importSeg(
        'LABELMAP',
        segRow,
        segColumn,
        'sop',
        { labels: EXPECTED_LABELS_16_BIT, bitsAllocated: 16 }
      );

      expect(pixelsForSlice(TARGET_SLICE)).toEqual(EXPECTED_LABELS_16_BIT);
      expect(pixelsForSlice(0)).toEqual(new Array(ROWS * COLUMNS).fill(0));
    }
  );
});
