/*
 * Each slice contour returned by `generateContourSetsFromLabelmap` must
 * reference the source image that the contour lies on. The RTSTRUCT writer
 * uses `sliceContour.referencedImageId` for the ContourImageSequence of every
 * contour.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';

const mockState = {
  volume: null,
  images: {},
  contourSets: [],
};

jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');
  const cache = {
    getVolume: (volumeId) =>
      mockState.volume?.volumeId === volumeId ? mockState.volume : undefined,
    getImage: (imageId) => mockState.images[imageId],
  };
  return {
    ...actual,
    cache,
    getWebWorkerManager: () => ({
      registerWorker: () => undefined,
      executeTask: async () => mockState.contourSets,
    }),
  };
});

jest.mock('../src/utilities/registerComputeWorker', () => ({
  registerComputeWorker: () => undefined,
}));

jest.mock('../src/utilities/segmentation/utilsForWorker', () => ({
  triggerWorkerProgress: () => undefined,
}));

const { metaData } = require('@cornerstonejs/core');
const {
  generateContourSetsFromLabelmap,
} = require('../src/utilities/contours/generateContourSetsFromLabelmap');

const planes = {};

metaData.addProvider((type, imageId) => {
  const plane = planes[imageId];
  if (!plane) {
    return;
  }
  switch (type) {
    case 'imagePlaneModule':
      return {
        imagePositionPatient: plane.origin,
        rowCosines: plane.rowCosines,
        columnCosines: plane.columnCosines,
        rowPixelSpacing: plane.spacing[1],
        columnPixelSpacing: plane.spacing[0],
        rows: 4,
        columns: 4,
      };
    case 'imagePixelModule':
      return {
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        pixelRepresentation: 1,
        photometricInterpretation: 'MONOCHROME2',
        samplesPerPixel: 1,
      };
    case 'generalSeriesModule':
      return { modality: 'CT' };
    default:
      return;
  }
}, 10000);

/**
 * Builds a labelmap volume of `numSlices` slices whose images are derived
 * from source images `src:<prefix>:<k>`, and returns the world position of
 * slice k.
 */
function setupVolume({
  prefix,
  numSlices,
  origin,
  rowCosines,
  columnCosines,
  spacing,
}) {
  const normal = [
    rowCosines[1] * columnCosines[2] - rowCosines[2] * columnCosines[1],
    rowCosines[2] * columnCosines[0] - rowCosines[0] * columnCosines[2],
    rowCosines[0] * columnCosines[1] - rowCosines[1] * columnCosines[0],
  ];
  const sliceOrigin = (k) => [
    origin[0] + normal[0] * spacing[2] * k,
    origin[1] + normal[1] * spacing[2] * k,
    origin[2] + normal[2] * spacing[2] * k,
  ];

  mockState.images = {};
  const imageIds = [];
  for (let k = 0; k < numSlices; k++) {
    const segImageId = `seg:${prefix}:${k}`;
    const srcImageId = `src:${prefix}:${k}`;
    imageIds.push(segImageId);
    mockState.images[segImageId] = {
      imageId: segImageId,
      referencedImageId: srcImageId,
    };
    mockState.images[srcImageId] = {
      imageId: srcImageId,
      rows: 4,
      columns: 4,
      columnPixelSpacing: spacing[0],
      rowPixelSpacing: spacing[1],
    };
    planes[srcImageId] = {
      origin: sliceOrigin(k),
      rowCosines,
      columnCosines,
      spacing,
    };
  }

  mockState.volume = {
    volumeId: `labelmap:${prefix}`,
    imageIds,
    dimensions: [4, 4, numSlices],
    metadata: { FrameOfReferenceUID: '1.2.3' },
    voxelManager: {
      getCompleteScalarDataArray: () => new Uint8Array(16 * numSlices),
    },
    imageData: {
      getSpacing: () => spacing,
      getOrigin: () => origin,
      getDirection: () => [...rowCosines, ...columnCosines, ...normal],
    },
  };

  return { sliceOrigin, rowCosines, columnCosines, spacing };
}

/**
 * A square contour on slice k, shaped like the worker result: the worker
 * returns world points and no slice index.
 */
function sliceContour(geometry, k) {
  const { sliceOrigin, rowCosines, columnCosines, spacing } = geometry;
  const o = sliceOrigin(k);
  const at = (i, j) => [
    o[0] + rowCosines[0] * spacing[0] * i + columnCosines[0] * spacing[1] * j,
    o[1] + rowCosines[1] * spacing[0] * i + columnCosines[1] * spacing[1] * j,
    o[2] + rowCosines[2] * spacing[0] * i + columnCosines[2] * spacing[1] * j,
  ];
  return {
    contours: [{ type: 'CLOSED_PLANAR', contourPoints: [0, 1, 2, 3] }],
    polyData: {
      points: [at(1.5, 1), at(2, 1.5), at(1.5, 2), at(1, 1.5)],
      lines: [],
    },
  };
}

function run(volumeId) {
  return generateContourSetsFromLabelmap({
    segmentations: {
      segmentationId: 'seg',
      representationData: { Labelmap: { volumeId } },
      segments: [null, { segmentIndex: 1, label: 'Liver', color: [1, 2, 3] }],
    },
  });
}

describe('generateContourSetsFromLabelmap referencedImageId', () => {
  beforeEach(() => {
    mockState.contourSets = [];
  });

  it('references the source image of each slice (axial, patient coordinates)', async () => {
    const geometry = setupVolume({
      prefix: 'axial',
      numSlices: 5,
      origin: [-120.5, 33.25, -310],
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      spacing: [0.7, 0.7, 2.5],
    });
    mockState.contourSets = [
      {
        segment: { segmentIndex: 1 },
        sliceContours: [1, 2, 4].map((k) => sliceContour(geometry, k)),
      },
    ];

    const [contourSet] = await run('labelmap:axial');

    expect(contourSet.sliceContours.map((c) => c.referencedImageId)).toEqual([
      'src:axial:1',
      'src:axial:2',
      'src:axial:4',
    ]);
  });

  it('references the source image of each slice (oblique plane)', async () => {
    const c = Math.SQRT1_2;
    const geometry = setupVolume({
      prefix: 'oblique',
      numSlices: 3,
      origin: [10.5, -200, 45.75],
      rowCosines: [c, c, 0],
      columnCosines: [0, 0, -1],
      spacing: [0.5, 0.5, 3],
    });
    mockState.contourSets = [
      {
        segment: { segmentIndex: 1 },
        sliceContours: [0, 2].map((k) => sliceContour(geometry, k)),
      },
    ];

    const [contourSet] = await run('labelmap:oblique');

    expect(contourSet.sliceContours.map((s) => s.referencedImageId)).toEqual([
      'src:oblique:0',
      'src:oblique:2',
    ]);
  });

  it('keeps the first contour slice as the contour set reference', async () => {
    const geometry = setupVolume({
      prefix: 'single',
      numSlices: 3,
      origin: [0, 0, 0],
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      spacing: [1, 1, 1],
    });
    mockState.contourSets = [
      {
        segment: { segmentIndex: 1 },
        sliceContours: [sliceContour(geometry, 1)],
      },
    ];

    const [contourSet] = await run('labelmap:single');

    expect(contourSet.metadata.referencedImageId).toBe('src:single:1');
    expect(contourSet.sliceContours[0].referencedImageId).toBe('src:single:1');
    expect(contourSet.label).toBe('Liver');
  });
});
