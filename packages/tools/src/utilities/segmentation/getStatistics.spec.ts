import { utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkDataArray from '@kitware/vtk.js/Common/Core/DataArray';

const mockExecuteTask = jest.fn();

jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getWebWorkerManager: () => ({ executeTask: mockExecuteTask }),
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

import getStatistics from './getStatistics';
import {
  getSegmentationDataForWorker,
  prepareVolumeStrategyDataForWorker,
} from './utilsForWorker';

/**
 * A PET-like grid: 8 x 8 x 5 voxels of 4 x 4 x 3 mm at a patient origin.
 * The 1 cm^3 peak sphere then has a radius of 2 voxels on every axis.
 */
const dimensions: Types.Point3 = [8, 8, 5];
const spacing: Types.Point3 = [4, 4, 3];
const origin: Types.Point3 = [-150.5, -210.25, 87];
const [width, height, depth] = dimensions;
const frameSize = width * height;

function createImageData() {
  const imageData = vtkImageData.newInstance();
  imageData.setDimensions(dimensions);
  imageData.setSpacing(spacing);
  imageData.setOrigin(origin);
  imageData.setDirection([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  imageData.getPointData().setScalars(
    vtkDataArray.newInstance({
      numberOfComponents: 1,
      values: new Uint8Array(frameSize * depth),
    })
  );
  return imageData;
}

/**
 * Sets up a volume labelmap over an SUV image whose voxels are `hot` where
 * `isHot(i, j, k)` is true and 0 elsewhere, and a worker that reports
 * `centerIJK` as the only maximum.
 */
function setup(
  isHot: (i: number, j: number, k: number) => boolean,
  centerIJK: Types.Point3,
  { outsideSlices = 'undefined' }: { outsideSlices?: 'undefined' | 'null' } = {}
) {
  const hot = 10;
  const scalarData = new Float32Array(frameSize * depth);
  for (let k = 0; k < depth; k++) {
    for (let j = 0; j < height; j++) {
      for (let i = 0; i < width; i++) {
        if (isHot(i, j, k)) {
          scalarData[i + j * width + k * frameSize] = hot;
        }
      }
    }
  }
  const imageVoxelManager =
    utilities.VoxelManager.createScalarVolumeVoxelManager({
      dimensions,
      scalarData,
    }) as Types.IVoxelManager<number>;
  imageVoxelManager.getCompleteScalarDataArray = () => scalarData;

  if (outsideSlices === 'null') {
    // The voxel manager of an image volume (createImageVolumeVoxelManager)
    // reads an index before the first or after the last slice as null.
    imageVoxelManager.getAtIJKPoint = ([i, j, k]) => {
      const index = i + j * width + k * frameSize;
      const slice = Math.floor(index / frameSize);
      return slice < 0 || slice >= depth ? null : scalarData[index];
    };
  }

  (getSegmentationDataForWorker as jest.Mock).mockReturnValue({
    operationData: {},
    segVolumeId: 'segVolume',
    segImageIds: [],
    reconstructableVolume: true,
    indices: [1],
  });
  (prepareVolumeStrategyDataForWorker as jest.Mock).mockReturnValue({
    segmentationVoxelManager: {
      boundsIJK: [
        [centerIJK[0], centerIJK[0]],
        [centerIJK[1], centerIJK[1]],
        [centerIJK[2], centerIJK[2]],
      ],
      getCompleteScalarDataArray: () => new Uint8Array(frameSize * depth),
    },
    imageVoxelManager,
    segmentationImageData: createImageData(),
    imageData: createImageData(),
  });

  mockExecuteTask.mockResolvedValue({
    mean: { name: 'mean', value: hot },
    max: { name: 'max', value: hot },
    min: { name: 'min', value: hot },
    maxIJKs: [{ value: hot, pointIJK: centerIJK, pointLPS: [0, 0, 0] }],
    array: [],
  });
}

async function getPeak() {
  const stats = (await getStatistics({
    segmentationId: 'seg',
    segmentIndices: [1],
  })) as { peakValue?: { value: number } };
  return stats.peakValue?.value;
}

describe('getStatistics peak value', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('does not read the previous row for a maximum at the left edge', async () => {
    // A lesion on the three leftmost columns; the right of the image is 0.
    setup((i) => i <= 2, [0, 4, 2]);

    expect(await getPeak()).toBe(10);
  });

  it('does not read the next row for a maximum at the right edge', async () => {
    setup((i) => i >= width - 3, [width - 1, 4, 2]);

    expect(await getPeak()).toBe(10);
  });

  it('does not read the neighbouring slice for a maximum at the top or bottom row', async () => {
    setup((_i, j) => j <= 2, [4, 0, 2]);
    expect(await getPeak()).toBe(10);

    setup((_i, j) => j >= height - 3, [4, height - 1, 2]);
    expect(await getPeak()).toBe(10);
  });

  it('keeps the sphere mean for a maximum at the first or last slice', async () => {
    setup((_i, _j, k) => k <= 2, [4, 4, 0]);
    expect(await getPeak()).toBe(10);

    setup((_i, _j, k) => k >= depth - 3, [4, 4, depth - 1]);
    expect(await getPeak()).toBe(10);
  });

  it('does not count voxels outside the slices of an image volume', async () => {
    setup((_i, _j, k) => k <= 2, [4, 4, 0], { outsideSlices: 'null' });
    expect(await getPeak()).toBe(10);

    setup((_i, _j, k) => k >= depth - 3, [4, 4, depth - 1], {
      outsideSlices: 'null',
    });
    expect(await getPeak()).toBe(10);
  });

  it('averages the whole sphere for a maximum away from the edges', async () => {
    // Only the centre voxel is hot: the sphere of radius 2 voxels holds
    // 33 voxels, so the peak is 10 / 33.
    setup((i, j, k) => i === 4 && j === 4 && k === 2, [4, 4, 2]);

    expect(await getPeak()).toBeCloseTo(10 / 33, 10);
  });

  it('averages only the voxels inside the image at a corner', async () => {
    // Only the corner voxel is hot. Inside the image, the sphere around the
    // corner holds the 11 voxels with i, j, k >= 0 and
    // (i^2 + j^2 + k^2) / 4 <= 1.
    setup((i, j, k) => i === 0 && j === 0 && k === 0, [0, 0, 0]);

    expect(await getPeak()).toBeCloseTo(10 / 11, 10);
  });
});
