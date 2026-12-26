import { cache, volumeLoader } from '@cornerstonejs/core';
import CircleROITool from '../src/tools/annotation/CircleROITool';
import EllipticalROITool from '../src/tools/annotation/EllipticalROITool';
import PlanarFreehandROITool from '../src/tools/annotation/PlanarFreehandROITool';
import RectangleROITool from '../src/tools/annotation/RectangleROITool';
import { createDynamicPet, createSeries } from './statisticsSetup';

jest.mock('comlink', () => ({
  ...jest.requireActual('comlink'),
  expose: (worker) => (globalThis.mockComputeWorker = worker),
}));

/**
 * The layers of a volume are evenly spaced, and the position of an image in a
 * file is rounded. An ROI that is drawn on an image has to measure that image,
 * and nothing else, when a pane cuts the slice from the volume.
 */
const SLICES = 9;
const DRAWN = 4;
const SPACING = 1.3333333;

const POINTS = {
  // Centre and radius.
  circle: [
    [8, 8],
    [11.2, 8],
  ],
  // Bottom, top, left, right.
  ellipse: [
    [8, 12.2],
    [8, 3.8],
    [4.8, 8],
    [11.2, 8],
  ],
  rectangle: [
    [4.8, 4.8],
    [11.2, 4.8],
    [4.8, 10.2],
    [11.2, 10.2],
  ],
  freehand: [
    [4.8, 4.8],
    [11.2, 5.3],
    [9.8, 11.2],
  ],
};
const TOOLS = [
  ['circle', CircleROITool],
  ['ellipse', EllipticalROITool],
  ['rectangle', RectangleROITool],
  ['freehand', PlanarFreehandROITool],
];

const rounded = (decimals) => (k) =>
  Number((k * SPACING - 101.77).toFixed(decimals));
const allSlices = Array.from({ length: SLICES }, (_, k) => k);

async function createVolume(positionOf, options) {
  const imageIds = await createSeries('ct', allSlices.map(positionOf), {
    value: (k) => 100 * k,
    ...options,
  });
  const volume = await volumeLoader.createAndCacheVolumeFromImages(
    'ct-volume',
    imageIds
  );
  return { volume, imageIds };
}

/** Runs the statistics of a tool on a volume. Gives the values it reads. */
function measure(Tool, name, volume, { place, ...metadata }) {
  const { imageData } = volume;
  const target = {
    dimensions: imageData.getDimensions(),
    spacing: imageData.getSpacing(),
    origin: imageData.getOrigin(),
    direction: imageData.getDirection(),
    imageData,
    metadata: { Modality: 'CT' },
    hasPixelSpacing: true,
    voxelManager: volume.voxelManager,
  };
  const samples = [];
  const tool = new Tool();
  tool.getTargetImageData = () => target;
  tool.isSuvScaled = () => false;
  Object.assign(tool.configuration, {
    calculateStats: true,
    statsCalculator: {
      statsCallback: (sample) => samples.push(sample),
      getStatistics: () => ({ array: [] }),
    },
  });

  const points = POINTS[name].map(([x, y]) => place(x, y));
  const viewPlaneNormal = metadata.viewPlaneNormal ?? [0, 0, -1];
  const viewUp = [0, -1, 0];
  const viewport = {
    element: document.createElement('div'),
    worldToCanvas: ([x, y]) => [x, y],
    canvasToWorld: ([x, y]) => place(x, y),
    getViewReference: () => ({ viewPlaneNormal, viewUp }),
    getResolvedView: () => ({
      toICamera: () => ({ viewPlaneNormal, viewUp }),
    }),
  };
  const annotation = {
    invalidated: false,
    metadata: { viewPlaneNormal, viewUp, toolName: Tool.toolName, ...metadata },
    data: {
      handles: { points },
      contour: { polyline: points, closed: true },
      cachedStats: { [`volumeId:${volume.volumeId}`]: {} },
    },
  };
  if (Tool === RectangleROITool)
    tool._calculateCachedStats(annotation, viewPlaneNormal, viewUp, {
      viewport,
    });
  else tool._calculateCachedStats(annotation, viewport, {}, { viewport });

  return {
    count: samples.length,
    layers: [...new Set(samples.map(({ pointIJK }) => pointIJK[2]))],
    values: [...new Set(samples.map(({ value }) => value))],
  };
}

const atDepth = (z) => (x, y) => [x, y, z];

describe.each(TOOLS)('the %s on an image of a volume', (name, Tool) => {
  /** What the ROI measures where the images lie exactly on the layers. */
  async function onEvenSlices() {
    const { volume, imageIds } = await createVolume((k) => 2 * k);
    const result = measure(Tool, name, volume, {
      place: atDepth(2 * DRAWN),
      referencedImageId: imageIds[DRAWN],
    });
    cache.purgeCache();
    return result;
  }

  it.each([
    ['2 decimals', rounded(2)],
    ['3 decimals', rounded(3)],
    ['4 decimals', rounded(4)],
    ['one image 0.02 mm off', (k) => 2 * k + (k === DRAWN ? 0.02 : 0)],
    ['one image 0.02 mm off, back', (k) => 2 * k - (k === DRAWN ? 0.02 : 0)],
  ])('measures that image only: %s', async (_case, positionOf) => {
    const expected = await onEvenSlices();
    expect(expected.layers).toEqual([DRAWN]);
    expect(expected.count).toBeGreaterThan(10);

    const { volume, imageIds } = await createVolume(positionOf);
    for (const viewPlaneNormal of [
      [0, 0, -1],
      [0, 0, 1],
    ])
      expect(
        measure(Tool, name, volume, {
          place: atDepth(positionOf(DRAWN)),
          referencedImageId: imageIds[DRAWN],
          viewPlaneNormal,
        })
      ).toEqual(expected);
  });

  it('measures both layers of a plane between two images', async () => {
    const { volume, imageIds } = await createVolume((k) => 2 * k);
    const result = measure(Tool, name, volume, {
      place: atDepth(2 * DRAWN + 1),
      referencedImageId: imageIds[DRAWN],
    });
    expect(result.layers).toEqual([DRAWN, DRAWN + 1]);
  });

  it('measures the thickness that the annotation has', async () => {
    const { volume, imageIds } = await createVolume(rounded(3));
    const result = measure(Tool, name, volume, {
      place: atDepth(rounded(3)(DRAWN)),
      referencedImageId: imageIds[DRAWN],
      planeRestriction: { referencePlaneThickness: 2 * SPACING },
    });
    expect(result.layers).toEqual(
      expect.arrayContaining([DRAWN - 1, DRAWN, DRAWN + 1])
    );
  });
});

describe('the image of an annotation', () => {
  const freehand = (volume, options) =>
    measure(PlanarFreehandROITool, 'freehand', volume, options);

  it('counts by its name where the gaps between the images are uneven', async () => {
    // The gaps grow by 15 percent and shrink again. In the middle an image is
    // more than half a layer away from its own.
    const gaps = [1.7, 1.7, 1.7, 1.7, 2.3, 2.3, 2.3, 2.3];
    const positionOf = (k) => gaps.slice(0, k).reduce((sum, x) => sum + x, 0);
    const { volume, imageIds } = await createVolume(positionOf);

    for (const k of allSlices)
      expect(
        freehand(volume, {
          place: atDepth(positionOf(k)),
          referencedImageId: imageIds[k],
        }).values
      ).toEqual([100 * k]);
  });

  it('does not count when it belongs to another series', async () => {
    const { volume } = await createVolume((k) => 2 * k);
    const [other] = await createSeries('other', [2 * DRAWN + 0.02]);
    expect(
      freehand(volume, {
        place: atDepth(2 * DRAWN + 0.02),
        referencedImageId: other,
      }).layers
    ).toEqual([DRAWN, DRAWN + 1]);
  });

  it('does not count for a plane across the images', async () => {
    const { volume, imageIds } = await createVolume((k) => 2 * k);
    const sagittal = {
      viewPlaneNormal: [1, 0, 0],
      place: (x, y) => [8, x, y],
    };
    const { count } = freehand(volume, sagittal);
    expect(count).toBeGreaterThan(4);
    expect(
      freehand(volume, { ...sagittal, referencedImageId: imageIds[DRAWN] })
        .count
    ).toBe(count);
  });

  it('gives the layer in every phase of a 4D series', async () => {
    const positions = [0, 2.004, 3.996, 6];
    const { volume, groups } = await createDynamicPet(positions);
    for (const group of groups)
      expect(
        freehand(volume, {
          place: atDepth(positions[2]),
          referencedImageId: group[2],
        }).layers
      ).toEqual([2]);
  });
});
