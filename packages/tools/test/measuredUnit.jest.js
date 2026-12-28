import { cache, metaData, volumeLoader } from '@cornerstonejs/core';
import { getMeasuredUnit, trackSlices } from '../src/internal/measuredUnit';
import CircleROIStartEndThresholdTool from '../src/tools/segmentation/CircleROIStartEndThresholdTool';
import RectangleROIStartEndThresholdTool from '../src/tools/segmentation/RectangleROIStartEndThresholdTool';

// A PET volume with a factor to SUV for some of its images only. It makes no
// claim about its values, so the slices that a tool reads say the unit.

const SIZE = 16;
const COUNT = 8;
const FACTOR = 0.01;
const provider = (type, id) =>
  type === 'petSeriesModule' && String(id).startsWith('pet')
    ? { units: 'BQML' }
    : undefined;

beforeEach(() => metaData.addProvider(provider, 20000));
afterEach(() => {
  cache.purgeCache();
  metaData.removeProvider(provider);
});

/** The first `inSuv` slices are 2 SUV, the others 200 Bq/mL. */
function createPet(inSuv) {
  const area = SIZE * SIZE;
  const scalarData = new Float32Array(area * COUNT);
  scalarData.fill(2, 0, area * inSuv).fill(200, area * inSuv);
  const volume = volumeLoader.createLocalVolume('pet', {
    dimensions: [SIZE, SIZE, COUNT],
    spacing: [1, 1, 1],
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    metadata: { Modality: 'PT', FrameOfReferenceUID: 'frame' },
    scalarData,
  });
  volume.imageIds.forEach((id, k) => {
    cache.getImage(id).preScale = {
      enabled: true,
      scaled: true,
      scalingParameters: k < inSuv ? { suvbw: FACTOR } : {},
    };
  });
  if (inSuv === COUNT) volume.scaling = { PT: { suvbw: FACTOR } };
  return volume;
}

describe('getMeasuredUnit', () => {
  const NO_CLAIM = { isPreScaled: false, isSuvScaled: false };
  const unitOf = (slices, target = 'volumeId:pet', modality = 'PT') =>
    getMeasuredUnit(modality, 'pet:0', NO_CLAIM, target, new Set(slices));

  it.each([
    ['slices in SUV', [0, 3], 'SUV'],
    ['slices in Bq/mL', [4, 7], 'raw'],
    ['slices of both', [3, 4], 'unknown'],
    ['no slices', [], 'raw'],
    ['slices outside the volume', [-1, 40], 'raw'],
  ])('follows %s', (_name, slices, unit) => {
    createPet(4);
    expect(unitOf(slices)).toBe(unit);
  });

  it('keeps a claim that covers the whole volume', () => {
    createPet(COUNT);
    const claim = { isPreScaled: true, isSuvScaled: true };
    expect(
      getMeasuredUnit('PT', 'pet:0', claim, 'volumeId:pet', new Set([1]))
    ).toBe('SUV');
  });

  it('asks the slices for a PET volume only', () => {
    createPet(4);
    expect(unitOf([0], 'volumeId:pet', 'CT')).toBe('HU');
    expect(unitOf([0], 'imageId:pet_slice_0')).toBe('raw');
    expect(unitOf([0], 'volumeId:gone')).toBe('raw');
  });

  it('reads the images of the phase that the target names', () => {
    const images = [0, 1, 2, 3].map((n) => `phase:${n}`);
    const suvOnlyInSecond = (id) => id === images[2] || id === images[3];
    jest.spyOn(cache, 'getVolume').mockReturnValue({
      imageIds: images,
      dimensionGroupNumber: 1,
      getDimensionGroupSliceImageIds: (group) =>
        images.slice(2 * group - 2, 2 * group),
    });
    jest.spyOn(cache, 'getImage').mockImplementation((id) => ({
      preScale: {
        scaled: true,
        scalingParameters: suvOnlyInSecond(id) ? { suvbw: FACTOR } : {},
      },
    }));
    const target = (group) =>
      `volumeId:pet?sliceIndex=0&viewPlaneNormal=0,0,1&dimensionGroupNumber=${group}`;

    expect(unitOf([0, 1], target(1))).toBe('raw');
    expect(unitOf([0, 1], target(2))).toBe('SUV');
    jest.restoreAllMocks();
  });
});

it('trackSlices passes every voxel on and keeps its slice', () => {
  const callback = jest.fn();
  const { slices, onSample } = trackSlices(callback);
  const voxels = [2, 2, 5].map((k) => ({ value: k, pointIJK: [0, 0, k] }));
  voxels.forEach(onSample);

  expect(callback.mock.calls).toEqual(voxels.map((voxel) => [voxel]));
  expect([...slices]).toEqual([2, 5]);
});

describe('a threshold ROI over several slices of that volume', () => {
  function measure(Tool, [first, last], volume) {
    const viewPlaneNormal = [0, 0, -1];
    const viewUp = [0, -1, 0];
    const tool = new Tool({ configuration: { storePointData: false } });
    tool.getTargetImageData = () => ({
      imageData: volume.imageData,
      dimensions: volume.dimensions,
      spacing: volume.spacing,
      hasPixelSpacing: true,
    });
    const points =
      Tool === CircleROIStartEndThresholdTool
        ? [
            [8, 8, first],
            [11, 8, first],
          ]
        : [
            [5, 5, first],
            [10, 5, first],
            [5, 10, first],
            [10, 10, first],
          ];
    const annotation = {
      metadata: { viewPlaneNormal, viewUp, spacingInNormal: 1 },
      data: {
        startCoordinate: first,
        endCoordinate: last,
        handles: { points },
        cachedStats: { projectionPoints: [] },
      },
    };
    const viewport = {
      id: 'pane',
      getVolumeId: () => volume.volumeId,
      getViewReference: () => ({}),
      getResolvedView: () => ({
        toICamera: () => ({ viewPlaneNormal, viewUp, focalPoint: [8, 8, 0] }),
      }),
      worldToCanvas: ([x, y]) => [x, y],
      canvasToWorld: ([x, y]) => [x, y, first],
    };
    const target = `volumeId:${volume.volumeId}`;
    tool._computeProjectionPoints(annotation, volume);
    tool._computePointsInsideVolume(
      annotation,
      ...(Tool === CircleROIStartEndThresholdTool
        ? [volume, target]
        : [target, volume]),
      { viewport }
    );
    const { mean, modalityUnit } = annotation.data.cachedStats.statistics;
    return `${mean} ${modalityUnit}`;
  }

  describe.each([
    [
      RectangleROIStartEndThresholdTool.toolName,
      RectangleROIStartEndThresholdTool,
    ],
    [CircleROIStartEndThresholdTool.toolName, CircleROIStartEndThresholdTool],
  ])('%s', (_name, Tool) => {
    it.each([
      ['in SUV', [0, 3], '2 SUV'],
      ['in Bq/mL', [4, 7], '200 raw'],
      ['of both', [2, 5], '101 unknown'],
    ])('has the unit of slices %s', (_slices, range, expected) => {
      expect(measure(Tool, range, createPet(4))).toBe(expected);
    });

    it('is in SUV over a volume that is', () => {
      expect(measure(Tool, [0, 7], createPet(COUNT))).toBe('2 SUV');
    });
  });
});
