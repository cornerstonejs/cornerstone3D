import { cache, metaData } from '@cornerstonejs/core';

// The real compute worker runs in the test thread: comlink's expose hands the
// worker object over, and the web worker manager calls it directly.
jest.mock('comlink', () => ({
  expose: (worker) => {
    globalThis.mockComputeWorker = worker;
  },
}));

jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getWebWorkerManager: () => ({
    executeTask: async (_workerName, methodName, args) =>
      globalThis.mockComputeWorker[methodName](args),
  }),
}));

jest.mock('../registerComputeWorker', () => ({
  registerComputeWorker: jest.fn(),
}));

jest.mock('../../stateManagement/segmentation/getSegmentation', () => ({
  getSegmentation: jest.fn(),
}));

import '../../workers/computeWorker';
import getStatistics from './getStatistics';
import { getSegmentation } from '../../stateManagement/segmentation/getSegmentation';

/**
 * A CT stack of 4 x 4 images of 0.5 x 0.8 mm pixels: an axial image and a
 * coronal localizer of the same series. The images do not form a volume, so
 * getStatistics measures the labelmap as a stack.
 */
const columns = 4;
const rows = 4;
const columnPixelSpacing = 0.5;
const rowPixelSpacing = 0.8;
const pixelArea = columnPixelSpacing * rowPixelSpacing;

const axial = {
  rowCosines: [1, 0, 0],
  columnCosines: [0, 1, 0],
  imagePositionPatient: [-120.5, -98.25, 37.5],
};
const coronal = {
  rowCosines: [1, 0, 0],
  columnCosines: [0, 0, -1],
  imagePositionPatient: [-120.5, 14.75, 80],
};

type Slice = {
  plane: typeof axial;
  // The slice thickness and spacing between slices of the CT image
  sliceThickness?: number;
  spacingBetweenSlices?: number;
  // Segment index of pixel (i, j)
  segment: (i: number, j: number) => number;
};

const metadata = new Map<string, Record<string, unknown>>();
const images = new Map<string, Record<string, unknown>>();

metaData.addProvider((type, imageId) => metadata.get(imageId)?.[type], 10000);

function imagePlaneModule(plane, extra = {}) {
  return {
    ...extra,
    rowCosines: plane.rowCosines,
    columnCosines: plane.columnCosines,
    imageOrientationPatient: [...plane.rowCosines, ...plane.columnCosines],
    imagePositionPatient: plane.imagePositionPatient,
    columnPixelSpacing,
    rowPixelSpacing,
    pixelSpacing: [rowPixelSpacing, columnPixelSpacing],
    frameOfReferenceUID: '1.2.3.4.5',
    columns,
    rows,
  };
}

function addImage(imageId, plane, planeExtra, pixelData, referencedImageId?) {
  metadata.set(imageId, {
    imagePlaneModule: imagePlaneModule(plane, planeExtra),
    generalSeriesModule: {
      modality: 'CT',
      seriesInstanceUID: '1.2.3.4.6',
    },
    imagePixelModule: {
      bitsAllocated: 16,
      bitsStored: 16,
      highBit: 15,
      pixelRepresentation: 1,
      photometricInterpretation: 'MONOCHROME2',
      samplesPerPixel: 1,
    },
  });
  images.set(imageId, {
    imageId,
    referencedImageId,
    columns,
    rows,
    width: columns,
    height: rows,
    columnPixelSpacing,
    rowPixelSpacing,
    sizeInBytes: pixelData.byteLength,
    getPixelData: () => pixelData,
  });
}

/** Caches the CT images and their labelmap images, as a stack segmentation. */
function setup(slices: Slice[]) {
  metadata.clear();
  images.clear();
  const segImageIds = slices.map(
    ({ plane, sliceThickness, spacingBetweenSlices, segment }, n) => {
      const ctImageId = `ct:${n}`;
      const segImageId = `seg:${n}`;
      const ctPixelData = new Int16Array(columns * rows);
      const segPixelData = new Uint8Array(columns * rows);
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < columns; i++) {
          ctPixelData[i + j * columns] = 40 + n;
          segPixelData[i + j * columns] = segment(i, j);
        }
      }
      addImage(
        ctImageId,
        plane,
        { sliceThickness, spacingBetweenSlices },
        ctPixelData
      );
      // A derived labelmap image keeps the plane of its image but not its
      // slice thickness
      addImage(segImageId, plane, {}, segPixelData, ctImageId);
      return segImageId;
    }
  );

  (getSegmentation as jest.Mock).mockReturnValue({
    segmentationId: 'seg',
    representationData: { Labelmap: { imageIds: segImageIds } },
  });
}

const firstPixels = (count: number) => (i: number, j: number) =>
  i + j * columns < count ? 1 : 0;

type Stats = {
  count: { value: number };
  mean: { value: number };
  volume: { value: number; unit: string };
};

describe('getStatistics volume of a stack labelmap', () => {
  beforeEach(() => {
    jest
      .spyOn(cache, 'getImage')
      .mockImplementation((imageId) => images.get(imageId) as never);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('measures the volume with the slice thickness of the images', async () => {
    setup([
      { plane: axial, sliceThickness: 2.5, segment: firstPixels(3) },
      { plane: coronal, sliceThickness: 2.5, segment: firstPixels(5) },
    ]);

    const stats = (await getStatistics({
      segmentationId: 'seg',
      segmentIndices: [1],
    })) as Stats;

    expect(stats.count.value).toBe(8);
    expect(stats.mean.value).toBeCloseTo((3 * 40 + 5 * 41) / 8, 6);
    expect(stats.volume.value).toBeCloseTo(8 * pixelArea * 2.5, 6);
  });

  it('measures the volume of each segment in individual mode', async () => {
    setup([
      {
        plane: axial,
        sliceThickness: 3,
        segment: (i, j) => (j === 0 ? 1 : j === 1 ? 2 : 0),
      },
      {
        plane: coronal,
        sliceThickness: 3,
        segment: (i, j) => (j === 3 && i < 2 ? 2 : 0),
      },
    ]);

    const stats = (await getStatistics({
      segmentationId: 'seg',
      segmentIndices: [1, 2],
      mode: 'individual',
    })) as { [segmentIndex: number]: Stats };

    expect(stats[1].count.value).toBe(4);
    expect(stats[1].volume.value).toBeCloseTo(4 * pixelArea * 3, 6);
    expect(stats[2].count.value).toBe(6);
    expect(stats[2].volume.value).toBeCloseTo(6 * pixelArea * 3, 6);
  });

  it('uses the spacing between slices without a slice thickness', async () => {
    setup([
      { plane: axial, spacingBetweenSlices: 1.25, segment: firstPixels(2) },
      { plane: coronal, spacingBetweenSlices: 1.25, segment: firstPixels(2) },
    ]);

    const stats = (await getStatistics({
      segmentationId: 'seg',
      segmentIndices: [1],
    })) as Stats;

    expect(stats.volume.value).toBeCloseTo(4 * pixelArea * 1.25, 6);
  });

  it('falls back to the column pixel spacing without either', async () => {
    setup([
      { plane: axial, segment: firstPixels(2) },
      { plane: coronal, segment: firstPixels(1) },
    ]);

    const stats = (await getStatistics({
      segmentationId: 'seg',
      segmentIndices: [1],
    })) as Stats;

    expect(stats.volume.value).toBeCloseTo(
      3 * pixelArea * columnPixelSpacing,
      6
    );
  });

  it('uses 1 mm when the image has no image plane metadata', async () => {
    setup([
      { plane: axial, sliceThickness: 2.5, segment: firstPixels(2) },
      { plane: coronal, sliceThickness: 2.5, segment: firstPixels(2) },
    ]);
    delete metadata.get('ct:0').imagePlaneModule;
    delete metadata.get('ct:1').imagePlaneModule;

    const stats = (await getStatistics({
      segmentationId: 'seg',
      segmentIndices: [1],
    })) as Stats;

    expect(stats.count.value).toBe(4);
    expect(stats.volume.value).toBeCloseTo(4 * pixelArea, 6);
  });

  it('gives a volume of 0 for an empty segment', async () => {
    setup([
      { plane: axial, sliceThickness: 2.5, segment: () => 0 },
      { plane: coronal, sliceThickness: 2.5, segment: () => 0 },
    ]);

    const stats = (await getStatistics({
      segmentationId: 'seg',
      segmentIndices: [1],
    })) as Stats;

    expect(stats.count.value).toBe(0);
    expect(stats.volume.value).toBe(0);
  });
});
