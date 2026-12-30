import { describe, it, expect, jest } from '@jest/globals';

// A SEG frame may share the Frame of Reference of its source image and still
// start at a different Image Position (Patient) (PS3.3 A.51 allows a different
// sampling or extent). Runs such SEGs through the production import path
// (createFromDicomSegImageId -> createLabelmapsFromSegImageIds ->
// insertPixelDataPlanar / insertOverlappingPixelDataPlanar) and checks every
// label against its patient position. Only the derived-labelmap image factory
// is stubbed, as in the other SEG suites.
// Pixels in each stubbed labelmap image (the source Rows x Columns).
let mockLabelmapLength = 6;
jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');
  return {
    ...actual,
    imageLoader: {
      ...actual.imageLoader,
      createAndCacheDerivedLabelmapImage: (referencedImageId) => {
        const pixelData = new Uint8Array(mockLabelmapLength);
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
  LABELMAP_SEG_SOP_CLASS_UID,
  BINARY_SEG_SOP_CLASS_UID,
  CT_SOP_CLASS_UID,
  SERIES_INSTANCE_UID,
  FRAME_OF_REFERENCE_UID,
  IN_PLANE_ORIENTATIONS,
  sopInstanceUidForSlice,
  makeReferencedStack,
} = require('./helpers/segRoundTrip');

// Non-square, anisotropic source. The test geometry is worked out in
// source-local coordinates: pixel (row r, column c) of slice z is at local
// (c * COLUMN_SPACING, r * ROW_SPACING, z). It is mapped to patient
// coordinates (see SOURCE_FRAMES) only where the adapter reads it.
const ROWS = 2;
const COLUMNS = 3;
const ROW_SPACING = 2;
const COLUMN_SPACING = 0.5;
const SLICE_COUNT = 2;
const TARGET_SLICE = 1;

// prettier-ignore
const LABELS = [
  1, 2, 0,
  2, 0, 3,
];

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

// Where the source sits in the patient: an origin and the row and column
// cosines of its planes. A non-zero origin and non-axial planes make a missing
// source-position term, or a mix-up of patient and grid axes, visible.
const COS30 = Math.cos(Math.PI / 6);
const COS20 = Math.cos(Math.PI / 9);
const SIN20 = Math.sin(Math.PI / 9);
const SOURCE_FRAMES = [
  ['axial source at the origin', [0, 0, 0], [1, 0, 0], [0, 1, 0]],
  ['axial source, offset origin', [-120.3, 87.1, -41.7], [1, 0, 0], [0, 1, 0]],
  [
    'coronal source, offset origin',
    [-120.3, 87.1, 40.2],
    [1, 0, 0],
    [0, 0, -1],
  ],
  [
    'oblique source, offset origin',
    [12.5, -7.25, 3],
    [COS30, 0.5, 0],
    [-0.5 * COS20, COS30 * COS20, -SIN20],
  ],
].map(([name, origin, rowCosines, columnCosines]) => [
  name,
  {
    origin,
    rowCosines,
    columnCosines,
    normal: cross(rowCosines, columnCosines),
  },
]);
const AXIAL_SOURCE = SOURCE_FRAMES[0][1];
const OBLIQUE_SOURCE = SOURCE_FRAMES[3][1];
const directionToPatient = (frame, v) =>
  [0, 1, 2].map(
    (k) =>
      v[0] * frame.rowCosines[k] +
      v[1] * frame.columnCosines[k] +
      v[2] * frame.normal[k]
  );
const positionToPatient = (frame, p) =>
  directionToPatient(frame, p).map((v, k) => v + frame.origin[k]);
const sourcePosition = (r, c) => [
  c * COLUMN_SPACING,
  r * ROW_SPACING,
  TARGET_SLICE,
];
// Spacing of the source axis that a SEG axis is parallel to. This is the
// sampling PS3.3 C.8.20.2 implies for a SEG without its own Pixel Spacing; the
// adapter applies the same rule, so the test without Pixel Spacing checks the
// rule, not an independent derivation of it.
const spacingAlong = (axis) =>
  Math.abs(axis[0]) > 0.5 ? COLUMN_SPACING : ROW_SPACING;

/**
 * Geometry of a SEG frame with the given cosines that covers the source
 * slice moved by `rowShift` rows and `columnShift` columns.
 */
function segGeometry(segRow, segColumn, [rowShift, columnShift]) {
  const shift = [columnShift * COLUMN_SPACING, rowShift * ROW_SPACING, 0];
  const corners = [
    [0, 0],
    [0, COLUMNS - 1],
    [ROWS - 1, 0],
    [ROWS - 1, COLUMNS - 1],
  ].map(([r, c]) => sourcePosition(r, c).map((v, k) => v + shift[k]));
  const columnStep = spacingAlong(segRow);
  const rowStep = spacingAlong(segColumn);
  const alongRow = corners.map((p) => dot(p, segRow));
  const alongColumn = corners.map((p) => dot(p, segColumn));
  const columns =
    Math.round((Math.max(...alongRow) - Math.min(...alongRow)) / columnStep) +
    1;
  const rows =
    Math.round(
      (Math.max(...alongColumn) - Math.min(...alongColumn)) / rowStep
    ) + 1;
  const origin = [0, 1, 2].map(
    (k) =>
      segRow[k] * Math.min(...alongRow) +
      segColumn[k] * Math.min(...alongColumn)
  );
  origin[2] = TARGET_SLICE;
  const position = (i, j) =>
    origin.map(
      (v, k) => v + j * columnStep * segRow[k] + i * rowStep * segColumn[k]
    );
  return {
    rows,
    columns,
    origin,
    position,
    pixelSpacing: [rowStep, columnStep],
  };
}

const samePosition = (a, b) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-6;

/** The value of `labels` (on the source grid) at each SEG pixel. */
function sampleOnSeg(geometry, labels) {
  const values = new Uint8Array(geometry.rows * geometry.columns);
  for (let i = 0; i < geometry.rows; i++) {
    for (let j = 0; j < geometry.columns; j++) {
      const p = geometry.position(i, j);
      for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLUMNS; c++) {
          if (samePosition(p, sourcePosition(r, c))) {
            values[i * geometry.columns + j] = labels[r * COLUMNS + c];
          }
        }
      }
    }
  }
  return values;
}

/**
 * Independent of the adapter: the labels a reader should show on the source
 * grid, found by matching each source pixel to the SEG pixel at the same
 * patient position (brute force, no inverse transform).
 */
function expectedOnSource(geometry, segValues) {
  const expected = new Array(ROWS * COLUMNS).fill(0);
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLUMNS; c++) {
      for (let i = 0; i < geometry.rows; i++) {
        for (let j = 0; j < geometry.columns; j++) {
          if (samePosition(geometry.position(i, j), sourcePosition(r, c))) {
            expected[r * COLUMNS + c] = segValues[i * geometry.columns + j];
          }
        }
      }
    }
  }
  return expected;
}

/**
 * A naturalized SEG with one frame (LABELMAP) or one frame per entry of
 * `binaryFrames` (BINARY, [segmentNumber, framePixels]).
 */
function buildSeg({
  segmentationType,
  geometry,
  segRow,
  segColumn,
  labelmapFrame,
  binaryFrames,
  withPixelSpacing = true,
  frameOfReferenceUID = FRAME_OF_REFERENCE_UID,
  referenceBy = 'sop',
  positionIn = 'perFrame',
  sourceFrame = AXIAL_SOURCE,
  pixelSpacingOfFrame = {},
  asDecimalStrings = false,
  withOrientation = true,
}) {
  // As a DICOM parser hands over DS values: strings with limited precision.
  const ds = (values) =>
    asDecimalStrings
      ? values.map((v) => String(Number(v.toPrecision(6))))
      : values;
  const planePosition = {
    PlanePositionSequence: [
      {
        ImagePositionPatient: ds(
          positionToPatient(sourceFrame, geometry.origin)
        ),
      },
    ],
  };
  const isLabelmap = segmentationType === 'LABELMAP';
  const frames = isLabelmap ? [[undefined, labelmapFrame]] : binaryFrames;
  const multiframe = {
    SOPClassUID: isLabelmap
      ? LABELMAP_SEG_SOP_CLASS_UID
      : BINARY_SEG_SOP_CLASS_UID,
    SOPInstanceUID: '1.2.826.0.1.3680043.8.498.889',
    Modality: 'SEG',
    SegmentationType: segmentationType,
    Rows: geometry.rows,
    Columns: geometry.columns,
    NumberOfFrames: frames.length,
    BitsAllocated: isLabelmap ? 8 : 1,
    BitsStored: isLabelmap ? 8 : 1,
    HighBit: isLabelmap ? 7 : 0,
    ...(frameOfReferenceUID
      ? { FrameOfReferenceUID: frameOfReferenceUID }
      : {}),
    ReferencedSeriesSequence: { SeriesInstanceUID: SERIES_INSTANCE_UID },
    SharedFunctionalGroupsSequence: {
      ...(withOrientation
        ? {
            PlaneOrientationSequence: {
              ImageOrientationPatient: ds([
                ...directionToPatient(sourceFrame, segRow),
                ...directionToPatient(sourceFrame, segColumn),
              ]),
            },
          }
        : {}),
      ...(positionIn === 'shared' ? planePosition : {}),
      ...(withPixelSpacing
        ? {
            PixelMeasuresSequence: {
              PixelSpacing: ds(geometry.pixelSpacing),
              SliceThickness: 1,
            },
          }
        : {}),
    },
    PerFrameFunctionalGroupsSequence: frames.map(([segmentNumber], index) => ({
      ...(positionIn === 'perFrame' ? planePosition : {}),
      ...(pixelSpacingOfFrame[index]
        ? {
            PixelMeasuresSequence: {
              PixelSpacing: pixelSpacingOfFrame[index],
              SliceThickness: 1,
            },
          }
        : {}),
      // 'geometry': the source slice is found from the plane position only.
      ...(referenceBy === 'sop'
        ? {
            DerivationImageSequence: {
              SourceImageSequence: {
                ReferencedSOPClassUID: CT_SOP_CLASS_UID,
                ReferencedSOPInstanceUID: sopInstanceUidForSlice(TARGET_SLICE),
              },
            },
          }
        : {}),
      ...(isLabelmap
        ? {}
        : {
            SegmentIdentificationSequence: {
              ReferencedSegmentNumber: segmentNumber,
            },
          }),
    })),
    SegmentSequence: [1, 2, 3].map((segmentNumber) => ({
      SegmentNumber: segmentNumber,
      SegmentLabel: `Segment ${segmentNumber}`,
      SegmentAlgorithmType: 'MANUAL',
    })),
  };
  return {
    multiframe,
    framePixels: frames.map(([, pixels]) => pixels),
    sourceFrame,
  };
}

let schemeCount = 0;

async function importSeg(
  { multiframe, framePixels, sourceFrame },
  {
    frameOfReferenceInPlaneOnly = false,
    sourcePixelSpacing = [ROW_SPACING, COLUMN_SPACING],
    imageData = undefined,
    objectCosines = false,
    rows = ROWS,
    columns = COLUMNS,
  } = {}
) {
  const stack = makeReferencedStack(SLICE_COUNT, {
    rows,
    columns,
    pixelSpacingForSlice: () => sourcePixelSpacing,
    positionForSlice: (sliceIndex) =>
      positionToPatient(sourceFrame, [0, 0, sliceIndex]),
    orientationForSlice: () => [
      ...sourceFrame.rowCosines,
      ...sourceFrame.columnCosines,
    ],
  });
  const scheme = `segorigin${++schemeCount}`;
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
    get: (type, imageId) => {
      if (type === 'instance' && imageId === segImageId) {
        return multiframe;
      }
      const value = stack.metadataProvider.get(type, imageId);
      if (objectCosines && type === 'imagePlaneModule' && value) {
        // A provider that gives the cosines as {x, y, z} and no combined
        // orientation.
        const { imageOrientationPatient: _, ...plane } = value;
        const xyz = ([x, y, z]) => ({ x, y, z });
        return {
          ...plane,
          rowCosines: xyz(value.rowCosines),
          columnCosines: xyz(value.columnCosines),
        };
      }
      if (imageData && type === 'ImageData' && value) {
        return { ...value, ...imageData };
      }
      if (frameOfReferenceInPlaneOnly && type === 'instance' && value) {
        const { FrameOfReferenceUID: _, ...instance } = value;
        return instance;
      }
      return value;
    },
  };

  const result = await createFromDicomSegImageId(stack.imageIds, segImageId, {
    metadataProvider,
    frameImageIds,
  });

  // One list of labelmap images per layer (more than one when segments
  // overlap), each read back per source slice.
  const layers = result.labelMapImages.map((images) => (sliceIndex) => {
    const image = images.find(
      (candidate) => candidate.referencedImageId === stack.imageIds[sliceIndex]
    );
    return Array.from(image.getPixelData());
  });
  return { result, layers };
}

const binaryFramesFor = (geometry, labels) =>
  [1, 2, 3].map((segmentNumber) => [
    segmentNumber,
    sampleOnSeg(
      geometry,
      labels.map((label) => (label === segmentNumber ? 1 : 0))
    ),
  ]);

// [rowShift, columnShift] of the SEG grid on the source grid, in source pixels.
const SHIFTS = [
  [0, 1],
  [0, -1],
  [1, 0],
  [-1, 0],
  [1, -2],
];

describe.each(['LABELMAP', 'BINARY'])(
  'importing a translated %s SEG',
  (segmentationType) => {
    describe.each(
      SOURCE_FRAMES.flatMap(([sourceName, sourceFrame]) =>
        IN_PLANE_ORIENTATIONS.map(([name, segRow, segColumn]) => [
          `${sourceName}, ${name}`,
          sourceFrame,
          segRow,
          segColumn,
        ])
      )
    )('%s', (_name, sourceFrame, segRow, segColumn) => {
      it.each(
        ['sop', 'geometry'].flatMap((referenceBy) =>
          SHIFTS.map((shift) => [shift.join(', '), referenceBy, shift])
        )
      )(
        'places each label at its patient position, shift (%s), referenced by %s',
        async (_label, referenceBy, shift) => {
          const geometry = segGeometry(segRow, segColumn, shift);
          const labelmapFrame = sampleOnSeg(geometry, LABELS);
          const { layers } = await importSeg(
            buildSeg({
              segmentationType,
              geometry,
              segRow,
              segColumn,
              labelmapFrame,
              binaryFrames: binaryFramesFor(geometry, LABELS),
              referenceBy,
              sourceFrame,
            })
          );

          const expected = expectedOnSource(geometry, labelmapFrame);
          // Some labels are still on the source after the shift.
          expect(expected.some(Boolean)).toBe(true);
          expect(layers).toHaveLength(1);
          expect(layers[0](TARGET_SLICE)).toEqual(expected);
          expect(layers[0](0)).toEqual(new Array(ROWS * COLUMNS).fill(0));
        }
      );
    });

    it('uses the source spacing when the SEG has no Pixel Spacing', async () => {
      const [, segRow, segColumn] = IN_PLANE_ORIENTATIONS[3]; // rotated 90
      const geometry = segGeometry(segRow, segColumn, [0, 1]);
      const labelmapFrame = sampleOnSeg(geometry, LABELS);
      const { layers } = await importSeg(
        buildSeg({
          segmentationType,
          geometry,
          segRow,
          segColumn,
          labelmapFrame,
          binaryFrames: binaryFramesFor(geometry, LABELS),
          withPixelSpacing: false,
        })
      );
      expect(layers[0](TARGET_SLICE)).toEqual(
        expectedOnSource(geometry, labelmapFrame)
      );
    });

    // prettier-ignore
    const LAST_COLUMN_EMPTY = [
      1, 2, 0,
      2, 3, 0,
    ];
    // prettier-ignore
    const FIRST_COLUMN_EMPTY = [
      0, 1, 2,
      0, 2, 3,
    ];
    it.each([
      ['0.3', 0.3, 0, AXIAL_SOURCE, 0, LAST_COLUMN_EMPTY],
      ['0.7', 0.7, 1, AXIAL_SOURCE, 0, LAST_COLUMN_EMPTY],
      ['0.7 (oblique source)', 0.7, 1, OBLIQUE_SOURCE, 0, LAST_COLUMN_EMPTY],
      ['-0.7 (rotated 90)', -0.7, -1, AXIAL_SOURCE, 3, FIRST_COLUMN_EMPTY],
    ])(
      'places a frame offset by %s columns at the nearest column',
      async (
        _label,
        fraction,
        nearestColumn,
        sourceFrame,
        orientation,
        labels
      ) => {
        const [, segRow, segColumn] = IN_PLANE_ORIENTATIONS[orientation];
        const geometry = segGeometry(segRow, segColumn, [0, 0]);
        const labelmapFrame = sampleOnSeg(geometry, labels);
        geometry.origin[0] += fraction * COLUMN_SPACING;
        const { layers } = await importSeg(
          buildSeg({
            segmentationType,
            geometry,
            segRow,
            segColumn,
            labelmapFrame,
            binaryFrames: [1, 2, 3].map((n) => [
              n,
              labelmapFrame.map((label) => (label === n ? 1 : 0)),
            ]),
            sourceFrame,
          })
        );
        // Shown where the nearest whole-column SEG would be.
        const nearest = segGeometry(segRow, segColumn, [0, nearestColumn]);
        expect(layers[0](TARGET_SLICE)).toEqual(
          expectedOnSource(nearest, labelmapFrame)
        );
      }
    );

    it('reads positions, orientation and spacing given as decimal strings', async () => {
      const [, segRow, segColumn] = IN_PLANE_ORIENTATIONS[5];
      const geometry = segGeometry(segRow, segColumn, [1, -1]);
      const labelmapFrame = sampleOnSeg(geometry, LABELS);
      const { layers } = await importSeg(
        buildSeg({
          segmentationType,
          geometry,
          segRow,
          segColumn,
          labelmapFrame,
          binaryFrames: binaryFramesFor(geometry, LABELS),
          sourceFrame: OBLIQUE_SOURCE,
          asDecimalStrings: true,
        })
      );
      expect(layers[0](TARGET_SLICE)).toEqual(
        expectedOnSource(geometry, labelmapFrame)
      );
    });

    it('takes the source Frame of Reference from the image plane module', async () => {
      const [, segRow, segColumn] = IN_PLANE_ORIENTATIONS[0];
      const geometry = segGeometry(segRow, segColumn, [0, 1]);
      const labelmapFrame = sampleOnSeg(geometry, LABELS);
      const { layers } = await importSeg(
        buildSeg({
          segmentationType,
          geometry,
          segRow,
          segColumn,
          labelmapFrame,
          binaryFrames: binaryFramesFor(geometry, LABELS),
        }),
        { frameOfReferenceInPlaneOnly: true }
      );
      expect(layers[0](TARGET_SLICE)).toEqual(
        expectedOnSource(geometry, labelmapFrame)
      );
    });

    it('refuses a SEG whose Pixel Spacing differs from the source', async () => {
      const [, segRow, segColumn] = IN_PLANE_ORIENTATIONS[0];
      // Same position, same size: before, this loaded 1:1, scaled wrongly.
      const geometry = segGeometry(segRow, segColumn, [0, 0]);
      geometry.pixelSpacing = [ROW_SPACING, 2 * COLUMN_SPACING];
      await expect(
        importSeg(
          buildSeg({
            segmentationType,
            geometry,
            segRow,
            segColumn,
            labelmapFrame: Uint8Array.from(LABELS),
            binaryFrames: [1, 2, 3].map((n) => [
              n,
              Uint8Array.from(LABELS, (label) => (label === n ? 1 : 0)),
            ]),
          })
        )
      ).rejects.toThrow(/Pixel Spacing/);
    });

    it('reads the plane position from the Shared Functional Groups', async () => {
      const [, segRow, segColumn] = IN_PLANE_ORIENTATIONS[2];
      const geometry = segGeometry(segRow, segColumn, [1, -1]);
      const labelmapFrame = sampleOnSeg(geometry, LABELS);
      const { layers } = await importSeg(
        buildSeg({
          segmentationType,
          geometry,
          segRow,
          segColumn,
          labelmapFrame,
          binaryFrames: binaryFramesFor(geometry, LABELS),
          positionIn: 'shared',
          sourceFrame: OBLIQUE_SOURCE,
        })
      );
      expect(layers[0](TARGET_SLICE)).toEqual(
        expectedOnSource(geometry, labelmapFrame)
      );
    });

    it('drops labels that fall outside the source image', async () => {
      const [, segRow, segColumn] = IN_PLANE_ORIENTATIONS[0];
      // One column to the right: SEG column 2 is at source column 3.
      const geometry = segGeometry(segRow, segColumn, [0, 1]);
      // prettier-ignore
      const segLabels = Uint8Array.from([
        1, 0, 0,
        0, 2, 3,
      ]);
      const { layers } = await importSeg(
        buildSeg({
          segmentationType,
          geometry,
          segRow,
          segColumn,
          labelmapFrame: segLabels,
          binaryFrames: [1, 2, 3].map((n) => [
            n,
            segLabels.map((label) => (label === n ? 1 : 0)),
          ]),
        })
      );
      const expected = expectedOnSource(geometry, segLabels);
      expect(expected).not.toContain(3);
      expect(layers[0](TARGET_SLICE)).toEqual(expected);
    });
  }
);

describe('importing a BINARY SEG in chunks', () => {
  it('rejects the import when a later BINARY chunk has a different Pixel Spacing', async () => {
    const [, segRow, segColumn] = IN_PLANE_ORIENTATIONS[0];
    const geometry = segGeometry(segRow, segColumn, [0, 1]);
    await expect(
      importSeg(
        buildSeg({
          segmentationType: 'BINARY',
          geometry,
          segRow,
          segColumn,
          binaryFrames: binaryFramesFor(geometry, LABELS),
          // Segment 3 is the last frame, which is read in a later chunk.
          pixelSpacingOfFrame: { 2: [ROW_SPACING, 2 * COLUMN_SPACING] },
        })
      )
    ).rejects.toThrow(/Pixel Spacing/);
  });
});

describe('importing a translated BINARY SEG with overlapping segments', () => {
  it('finds both layers by shared plane position without a source SOP reference', async () => {
    const [, segRow, segColumn] = IN_PLANE_ORIENTATIONS[0];
    const geometry = segGeometry(segRow, segColumn, [0, 0]);
    const { result, layers } = await importSeg(
      buildSeg({
        segmentationType: 'BINARY',
        geometry,
        segRow,
        segColumn,
        binaryFrames: [
          [1, Uint8Array.from([1, 1, 0, 0, 0, 0])],
          [2, Uint8Array.from([0, 1, 1, 0, 0, 0])],
        ],
        positionIn: 'shared',
        referenceBy: 'geometry',
      })
    );

    expect(result.overlappingSegments).toBe(true);
    expect(result.segmentsOnFrame[0]).toBeUndefined();
    expect(result.segmentsOnFrame[TARGET_SLICE]).toEqual([1, 2]);
    expect(layers.map((slice) => slice(TARGET_SLICE))).toEqual([
      [1, 1, 0, 0, 0, 0],
      [0, 2, 2, 0, 0, 0],
    ]);
  });

  it.each(
    SOURCE_FRAMES.flatMap(([sourceName, sourceFrame]) =>
      IN_PLANE_ORIENTATIONS.map(([name, segRow, segColumn]) => [
        `${sourceName}, ${name}`,
        sourceFrame,
        segRow,
        segColumn,
      ])
    )
  )(
    '%s: every layer is placed at its patient position',
    async (_name, sourceFrame, segRow, segColumn) => {
      // Segments 1 and 2 share source pixel 4.
      // prettier-ignore
      const masks = {
        1: [0, 1, 0, 0, 1, 0],
        2: [0, 0, 0, 0, 1, 1],
      };
      const geometry = segGeometry(segRow, segColumn, [0, -1]);
      const binaryFrames = [1, 2].map((n) => [
        n,
        sampleOnSeg(geometry, masks[n]),
      ]);
      const { result, layers } = await importSeg(
        buildSeg({
          segmentationType: 'BINARY',
          geometry,
          segRow,
          segColumn,
          binaryFrames,
          sourceFrame,
        })
      );

      expect(result.overlappingSegments).toBe(true);
      const expectedLayers = binaryFrames.map(([n, pixels]) =>
        expectedOnSource(geometry, pixels).map((value) => (value ? n : 0))
      );
      const importedLayers = layers.map((slice) => slice(TARGET_SLICE));
      expect(importedLayers).toEqual(expect.arrayContaining(expectedLayers));
      expect(importedLayers).toHaveLength(expectedLayers.length);
    }
  );

  it('rejects the import when an overlapping-path frame has a different Pixel Spacing', async () => {
    const [, segRow, segColumn] = IN_PLANE_ORIENTATIONS[0];
    const geometry = segGeometry(segRow, segColumn, [0, -1]);
    // Segments 1 and 2 overlap, which hands the import to the overlapping
    // path, where segment 3 is read.
    // prettier-ignore
    const masks = {
      1: [0, 1, 0, 0, 0, 0],
      2: [0, 1, 0, 0, 0, 0],
      3: [0, 0, 1, 0, 0, 0],
    };
    await expect(
      importSeg(
        buildSeg({
          segmentationType: 'BINARY',
          geometry,
          segRow,
          segColumn,
          binaryFrames: [1, 2, 3].map((n) => [
            n,
            sampleOnSeg(geometry, masks[n]),
          ]),
          pixelSpacingOfFrame: { 2: [ROW_SPACING, 2 * COLUMN_SPACING] },
        })
      )
    ).rejects.toThrow(/Pixel Spacing/);
  });
});

describe('SEG frames the adapter cannot relate to the source by position', () => {
  it.each([
    ['differs', '1.2.826.0.1.3680043.8.498.4'],
    ['is missing from the SEG', null],
  ])(
    'keeps the frame on the source grid when the Frame of Reference %s',
    async (_label, frameOfReferenceUID) => {
      const [, segRow, segColumn] = IN_PLANE_ORIENTATIONS[0];
      const geometry = segGeometry(segRow, segColumn, [0, 1]);
      const labelmapFrame = Uint8Array.from(LABELS);
      const { layers } = await importSeg(
        buildSeg({
          segmentationType: 'LABELMAP',
          geometry,
          segRow,
          segColumn,
          labelmapFrame,
          frameOfReferenceUID,
        })
      );
      // Positions in another Frame of Reference are not comparable, so the
      // frame is read as before this change.
      expect(layers[0](TARGET_SLICE)).toEqual(LABELS);
    }
  );

  it('keeps the frame on the source grid when the source has no Pixel Spacing', async () => {
    const [, segRow, segColumn] = IN_PLANE_ORIENTATIONS[0];
    const geometry = segGeometry(segRow, segColumn, [0, 1]);
    const labelmapFrame = Uint8Array.from(LABELS);
    const { layers } = await importSeg(
      buildSeg({
        segmentationType: 'LABELMAP',
        geometry,
        segRow,
        segColumn,
        labelmapFrame,
      }),
      // A normalized 'ImageData' module can repeat the plane module's default
      // spacing; only the instance tells that there is none.
      { sourcePixelSpacing: null, imageData: { PixelSpacing: [1, 1] } }
    );
    expect(layers[0](TARGET_SLICE)).toEqual(LABELS);
  });

  it('keeps the frame on the source grid when the SEG states no orientation', async () => {
    const [, segRow, segColumn] = IN_PLANE_ORIENTATIONS[0];
    // An origin offset that would move the labels if the frame were placed.
    const geometry = segGeometry(segRow, segColumn, [0, 1]);
    const { layers } = await importSeg(
      buildSeg({
        segmentationType: 'LABELMAP',
        geometry,
        segRow,
        segColumn,
        labelmapFrame: Uint8Array.from(LABELS),
        withOrientation: false,
      })
    );
    expect(layers[0](TARGET_SLICE)).toEqual(LABELS);
  });

  it('keeps the frame on the source grid when the SEG has no position, whatever its spacing', async () => {
    const [, segRow, segColumn] = IN_PLANE_ORIENTATIONS[0];
    const geometry = segGeometry(segRow, segColumn, [0, 0]);
    geometry.pixelSpacing = [ROW_SPACING, 2 * COLUMN_SPACING];
    const { layers } = await importSeg(
      buildSeg({
        segmentationType: 'LABELMAP',
        geometry,
        segRow,
        segColumn,
        labelmapFrame: Uint8Array.from(LABELS),
        positionIn: 'none',
      })
    );
    expect(layers[0](TARGET_SLICE)).toEqual(LABELS);
  });

  it('places the frame when the source plane gives its cosines as {x, y, z} objects', async () => {
    const [, segRow, segColumn] = IN_PLANE_ORIENTATIONS[0];
    const geometry = segGeometry(segRow, segColumn, [0, 1]);
    const labelmapFrame = sampleOnSeg(geometry, LABELS);
    const { layers } = await importSeg(
      buildSeg({
        segmentationType: 'LABELMAP',
        geometry,
        segRow,
        segColumn,
        labelmapFrame,
      }),
      { objectCosines: true }
    );
    expect(layers[0](TARGET_SLICE)).toEqual(
      expectedOnSource(geometry, labelmapFrame)
    );
  });
});

describe('segments whose every voxel placement clips', () => {
  // One column to the right: SEG column 2 is at source column 3, outside the
  // source image, so a segment drawn only there has no voxel on the source.
  const clippedGeometry = () => {
    const [, segRow, segColumn] = IN_PLANE_ORIENTATIONS[0];
    return {
      geometry: segGeometry(segRow, segColumn, [0, 1]),
      segRow,
      segColumn,
    };
  };

  it.each([
    [
      'without overlap',
      // prettier-ignore
      {
        1: [1, 0, 0, 0, 0, 0],
        2: [0, 0, 0, 0, 1, 0],
        3: [0, 0, 1, 0, 0, 0],
      },
      false,
    ],
    [
      'on the overlapping path',
      // Segments 1 and 2 share a placed pixel, so segment 3 is read by the
      // overlapping path.
      // prettier-ignore
      {
        1: [1, 0, 0, 0, 0, 0],
        2: [1, 0, 0, 0, 0, 0],
        3: [0, 0, 1, 0, 0, 0],
      },
      true,
    ],
  ])(
    'leaves the clipped segment out of segmentsOnFrame and centroids, %s',
    async (_label, masks, overlapping) => {
      const { geometry, segRow, segColumn } = clippedGeometry();
      const binaryFrames = [1, 2, 3].map((n) => [n, Uint8Array.from(masks[n])]);
      const { result } = await importSeg(
        buildSeg({
          segmentationType: 'BINARY',
          geometry,
          segRow,
          segColumn,
          binaryFrames,
        })
      );

      expect(result.overlappingSegments).toBe(overlapping);
      const onTarget = result.segmentsOnFrame[TARGET_SLICE];
      expect([...new Set(onTarget)].sort()).toEqual([1, 2]);
      expect(result.centroids.has(3)).toBe(false);
      for (const n of [1, 2]) {
        const centroid = result.centroids.get(n);
        expect(centroid.count).toBeGreaterThan(0);
        expect(Number.isFinite(centroid.world.x)).toBe(true);
      }
    }
  );
});

describe('the SEG pixel placed at the source origin', () => {
  it("steps to the aligned corner with the SEG's own Pixel Spacing", async () => {
    // A column-flipped SEG whose spacing differs from the source's 0.5 mm by
    // less than the drift tolerance. Its columns lie at x = 1.26 - 0.52 j mm,
    // that is 2.52, 1.48 and 0.44 source columns, so the aligned frame starts
    // at source column 0. Stepping by the source spacing would put it at
    // 0.52 and round it to column 1.
    const segRow = [-1, 0, 0];
    const segColumn = [0, 1, 0];
    const geometry = {
      rows: ROWS,
      columns: COLUMNS,
      origin: [1.26, 0, TARGET_SLICE],
      pixelSpacing: [ROW_SPACING, 0.52],
    };
    const { layers } = await importSeg(
      buildSeg({
        segmentationType: 'LABELMAP',
        geometry,
        segRow,
        segColumn,
        labelmapFrame: Uint8Array.from(LABELS),
      })
    );
    // Source (r, c) holds SEG (r, COLUMNS - 1 - c).
    // prettier-ignore
    expect(layers[0](TARGET_SLICE)).toEqual([
      0, 2, 1,
      3, 0, 2,
    ]);
  });

  it('keeps a label at the source origin when the SEG axes are rotated within tolerance', async () => {
    // A tall frame rotated in-plane by 0.0009 rad, which the orientation
    // tolerance accepts as the source orientation. The bottom-left corner of
    // the SEG then lies 599 * sin(0.0009) mm = 1.08 source columns left of
    // the origin; the frame must still start at the SEG pixel (0, 0).
    const rows = 600;
    const columns = 4;
    const angle = 0.0009;
    const segRow = [Math.cos(angle), Math.sin(angle), 0];
    const segColumn = [-Math.sin(angle), Math.cos(angle), 0];
    const geometry = {
      rows,
      columns,
      origin: [0, 0, TARGET_SLICE],
      pixelSpacing: [1, COLUMN_SPACING],
    };
    const labelmapFrame = new Uint8Array(rows * columns);
    labelmapFrame[0] = 1;
    labelmapFrame[rows * columns - 1] = 2;
    mockLabelmapLength = rows * columns;
    try {
      const { layers } = await importSeg(
        buildSeg({
          segmentationType: 'LABELMAP',
          geometry,
          segRow,
          segColumn,
          labelmapFrame,
        }),
        { rows, columns, sourcePixelSpacing: [1, COLUMN_SPACING] }
      );
      expect(layers[0](TARGET_SLICE)).toEqual(Array.from(labelmapFrame));
    } finally {
      mockLabelmapLength = ROWS * COLUMNS;
    }
  });
});
