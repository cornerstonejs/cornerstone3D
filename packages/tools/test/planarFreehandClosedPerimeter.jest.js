import PlanarFreehandROITool from '../src/tools/annotation/PlanarFreehandROITool';

/** An image data of voxels of 1 mm whose index is the world point. */
function createImage() {
  return {
    dimensions: [10, 10, 1],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    spacing: [1, 1, 1],
    origin: [0, 0, 0],
    imageData: { worldToIndex: ([x, y, z]) => [x, y, z] },
    worldToIndex: ([x, y, z]) => [x, y, z],
  };
}

const SQUARE = [
  [1, 1, 0],
  [3, 1, 0],
  [3, 3, 0],
  [1, 3, 0],
];

describe('The perimeter of a closed freehand contour', () => {
  it('counts the segment from the last point back to the first', () => {
    const tool = new PlanarFreehandROITool();
    const cachedStats = {};

    tool.configuration.statsCalculator = {
      statsCallback: () => undefined,
      getStatistics: () => ({ array: [] }),
    };
    const { area, calibrate } = tool.getCalibratedContourArea(
      {
        worldToCanvas: ([x, y]) => [x, y],
        canvasToWorld: ([x, y]) => [x, y, 0],
      },
      createImage(),
      SQUARE
    );
    tool.updateClosedCachedStats({
      points: SQUARE,
      imageData: createImage(),
      image: createImage(),
      metadata: { Modality: 'CT' },
      voxelManager: { getAtIJKPoint: () => 0 },
      cachedStats,
      targetId: 'target',
      modalityUnit: 'HU',
      area,
      calibratedScale: calibrate,
      annotation: {
        metadata: {
          viewPlaneNormal: [0, 0, 1],
          planeRestriction: { referencePlaneThickness: 1 },
        },
      },
    });

    expect(cachedStats.target.perimeter).toBe(8);
    expect(cachedStats.target.area).toBe(4);
  });
});

it('measures the filled region and includes both perimeters with either winding', () => {
  const tool = new PlanarFreehandROITool();
  const points = [
    [0, 0, 0],
    [10, 0, 0],
    [10, 10, 0],
    [0, 10, 0],
  ];
  const holes = [{ polyline: SQUARE }];
  const viewport = {
    worldToCanvas: ([x, y]) => [x, y],
    canvasToWorld: ([x, y]) => [x, y, 0],
  };
  const { area, calibrate } = tool.getCalibratedContourArea(
    viewport,
    createImage(),
    points,
    holes
  );
  expect(area).toBe(96);
  const cachedStats = {};
  const samples = [];
  tool.configuration.statsCalculator = {
    statsCallback: (s) => samples.push(s),
    getStatistics: () => ({ array: [] }),
  };
  tool.configuration.storePointData = true;
  tool.updateClosedCachedStats({
    points,
    imageData: createImage(),
    image: createImage(),
    metadata: { Modality: 'CT' },
    voxelManager: { getAtIJKPoint: ([i, j]) => (i === 2 && j === 2 ? 999 : 1) },
    cachedStats,
    targetId: 'target',
    modalityUnit: 'HU',
    area,
    calibratedScale: calibrate,
    annotation: {
      metadata: { viewPlaneNormal: [0, 0, 1] },
      data: { contour: { closed: true, polyline: points, holes } },
    },
  });
  expect(cachedStats.target.perimeter).toBe(48);
  expect(cachedStats.target.pointsInShape).toHaveLength(99);
  expect(
    cachedStats.target.pointsInShape.find((p) => p.value === 999)
  ).toBeUndefined();
  expect(samples).toHaveLength(99);
});
