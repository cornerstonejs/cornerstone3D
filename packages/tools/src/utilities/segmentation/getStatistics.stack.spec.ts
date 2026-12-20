import type { Types } from '@cornerstonejs/core';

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

jest.mock('../getPixelValueUnits', () => ({
  getPixelValueUnitsImageId: () => 'SUV',
}));

jest.mock('./utilsForWorker', () => ({
  triggerWorkerProgress: jest.fn(),
  getSegmentationDataForWorker: jest.fn(),
  prepareVolumeStrategyDataForWorker: jest.fn(),
  prepareStackDataForWorker: jest.fn(),
  getImageReferenceInfo: () => ({}),
}));

import '../../workers/computeWorker';
import getStatistics from './getStatistics';
import {
  getSegmentationDataForWorker,
  prepareStackDataForWorker,
} from './utilsForWorker';

/**
 * A stack of 8 x 8 PET images of 4 x 4 mm, which do not form a volume. The
 * 1 cm^3 peak sphere has an in-plane radius of 2 pixels.
 */
const columns = 8;
const rows = 8;
const frameSize = columns * rows;
// The z spacing that getImageDataMetadata gives an image of a stack.
const stackSpacing: Types.Point3 = [4, 4, 0.001];

type Slice = {
  origin: Types.Point3;
  direction?: number[];
  // Segment index and SUV of pixel (i, j)
  segment: (i: number, j: number) => number;
  suv: (i: number, j: number) => number;
};

const axial = [1, 0, 0, 0, 1, 0, 0, 0, 1];

function setup(slices: Slice[]) {
  const segmentationInfo = [];
  const imageInfo = [];

  for (const { origin, direction = axial, segment, suv } of slices) {
    const segScalarData = new Uint8Array(frameSize);
    const imageScalarData = new Float32Array(frameSize);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < columns; i++) {
        segScalarData[i + j * columns] = segment(i, j);
        imageScalarData[i + j * columns] = suv(i, j);
      }
    }
    segmentationInfo.push({
      scalarData: segScalarData,
      dimensions: [columns, rows, 1],
      spacing: stackSpacing,
      origin,
      direction,
    });
    imageInfo.push({
      scalarData: imageScalarData,
      dimensions: [columns, rows, 1],
      spacing: [4, 4],
    });
  }

  (getSegmentationDataForWorker as jest.Mock).mockReturnValue({
    operationData: {},
    segVolumeId: undefined,
    segImageIds: slices.map((_, n) => `seg:${n}`),
    reconstructableVolume: false,
    indices: [1],
  });
  (prepareStackDataForWorker as jest.Mock).mockReturnValue({
    segmentationInfo,
    imageInfo,
  });
}

const none = () => 0;
const inDisc = (ci: number, cj: number) => (i: number, j: number) =>
  (i - ci) ** 2 + (j - cj) ** 2 <= 4;

/**
 * A hot spot on the image of the stack at `hotSlice` with an SUV of 20 at
 * pixel (4, 3) and 10 in the 1 cm^3 disc around it, segmented there. The
 * other images are hotter (SUV 50) but have no segment.
 */
function hotSpotSlices(origins: Types.Point3[], hotSlice: number, direction?) {
  const disc = inDisc(4, 3);
  return origins.map((origin, n) =>
    n === hotSlice
      ? {
          origin,
          direction,
          segment: (i, j) => (disc(i, j) ? 1 : 0),
          suv: (i, j) => (i === 4 && j === 3 ? 20 : disc(i, j) ? 10 : 0),
        }
      : { origin, direction, segment: none, suv: () => 50 }
  );
}

// 13 pixels in the disc: one at 20 and twelve at 10
const expectedPeak = (20 + 12 * 10) / 13;

async function getStats() {
  return (await getStatistics({
    segmentationId: 'seg',
    segmentIndices: [1],
  })) as {
    max: { value: number };
    peakValue?: { value: number };
    peakPoint?: { value: number[] };
  };
}

describe('getStatistics peak value of a stack labelmap', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('measures the peak around a maximum on a later image of the stack', async () => {
    setup(
      hotSpotSlices(
        [
          [-150.5, -210.25, 87],
          [-150.5, -210.25, 91],
          [-150.5, -210.25, 97.5],
        ],
        2
      )
    );

    const stats = await getStats();

    expect(stats.max.value).toBe(20);
    expect(stats.peakValue.value).toBeCloseTo(expectedPeak, 6);
    expect(stats.peakPoint.value).toEqual([-150.5 + 16, -210.25 + 12, 97.5]);
  });

  it('measures the peak on the first image of the stack', async () => {
    setup(
      hotSpotSlices(
        [
          [-150.5, -210.25, 87],
          [-150.5, -210.25, 91],
        ],
        0
      )
    );

    const stats = await getStats();

    expect(stats.peakValue.value).toBeCloseTo(expectedPeak, 6);
  });

  it('measures the peak on a single oblique image', async () => {
    const c = Math.SQRT1_2;
    // Row along (x + z), column along y, normal along (z - x)
    const oblique = [c, 0, c, 0, 1, 0, -c, 0, c];
    setup(hotSpotSlices([[12.5, -40, -300]], 0, oblique));

    const stats = await getStats();

    expect(stats.peakValue.value).toBeCloseTo(expectedPeak, 6);
  });

  it('measures the peak of oblique images that share an in-plane position', async () => {
    const c = Math.SQRT1_2;
    const oblique = [c, 0, c, 0, 1, 0, -c, 0, c];
    // Images 6 mm apart along the normal of the oblique plane
    setup(
      hotSpotSlices(
        [
          [12.5, -40, -300],
          [12.5 - 6 * c, -40, -300 + 6 * c],
          [12.5 - 12 * c, -40, -300 + 12 * c],
        ],
        1,
        oblique
      )
    );

    const stats = await getStats();

    expect(stats.peakValue.value).toBeCloseTo(expectedPeak, 6);
  });

  it('gives each segment its own peak in individual mode', async () => {
    const disc = inDisc(4, 3);
    setup([
      {
        origin: [0, 0, 0],
        segment: (i, j) => (disc(i, j) ? 2 : 0),
        suv: (i, j) => (disc(i, j) ? 4 : 0),
      },
      {
        origin: [0, 0, 5],
        segment: (i, j) => (disc(i, j) ? 1 : 0),
        suv: (i, j) => (i === 4 && j === 3 ? 20 : disc(i, j) ? 10 : 0),
      },
    ]);
    (getSegmentationDataForWorker as jest.Mock).mockReturnValue({
      operationData: {},
      segVolumeId: undefined,
      segImageIds: ['seg:0', 'seg:1'],
      reconstructableVolume: false,
      indices: [1, 2],
    });

    const stats = (await getStatistics({
      segmentationId: 'seg',
      segmentIndices: [1, 2],
      mode: 'individual',
    })) as { [index: number]: { peakValue: { value: number } } };

    expect(stats[1].peakValue.value).toBeCloseTo(expectedPeak, 6);
    expect(stats[2].peakValue.value).toBeCloseTo(4, 6);
  });

  it('gives no peak for an empty segment', async () => {
    setup([
      { origin: [0, 0, 0], segment: none, suv: () => 5 },
      { origin: [0, 0, 5], segment: none, suv: () => 5 },
    ]);

    const stats = await getStats();

    expect(stats.peakValue).toBeUndefined();
  });
});
