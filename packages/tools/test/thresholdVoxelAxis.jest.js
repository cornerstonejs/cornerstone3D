import { cache, volumeLoader } from '@cornerstonejs/core';
import RectangleROIStartEndThresholdTool from '../src/tools/segmentation/RectangleROIStartEndThresholdTool';
import CircleROIStartEndThresholdTool from '../src/tools/segmentation/CircleROIStartEndThresholdTool';
import WholeBodySegmentTool from '../src/tools/annotation/WholeBodySegmentTool';
import { voxelSliceAxis } from '../src/utilities/planar/thresholdProjection';

const SIZE = 24;
const LAST = SIZE - 1;
const LESION = [12, 12, 12];

// One body: a cube of 1 mm voxels at 100 with a lesion of 1000, acquired four
// ways. `row` and `column` are the directions of the image rows and columns.
const ACQUISITIONS = {
  axial: { row: [1, 0, 0], column: [0, 1, 0], origin: [0, 0, 0] },
  sagittal: { row: [0, 1, 0], column: [0, 0, -1], origin: [LAST, 0, LAST] },
  coronal: { row: [1, 0, 0], column: [0, 0, -1], origin: [0, 0, LAST] },
  // An axial series of a patient who lies on the side.
  decubitus: { row: [0, 1, 0], column: [-1, 0, 0], origin: [LAST, 0, 0] },
};
const VIEWS = {
  axial: { viewPlaneNormal: [0, 0, -1], viewUp: [0, -1, 0] },
  sagittal: { viewPlaneNormal: [1, 0, 0], viewUp: [0, 0, 1] },
  coronal: { viewPlaneNormal: [0, -1, 0], viewUp: [0, 0, 1] },
};
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function acquire(name) {
  const { row, column, origin } = ACQUISITIONS[name];
  const normal = cross(row, column);
  const scalarData = new Int16Array(SIZE ** 3);
  for (let k = 0, index = 0; k < SIZE; k++)
    for (let j = 0; j < SIZE; j++)
      for (let i = 0; i < SIZE; i++, index++) {
        const point = origin.map(
          (o, a) => o + row[a] * i + column[a] * j + normal[a] * k
        );
        const distance = Math.hypot(...point.map((x, a) => x - LESION[a]));
        scalarData[index] = distance <= 2 ? 1000 : 100;
      }
  return volumeLoader.createLocalVolume(name, {
    dimensions: [SIZE, SIZE, SIZE],
    spacing: [1, 1, 1],
    origin,
    direction: [...row, ...column, ...normal],
    scalarData,
    metadata: { Modality: 'CT', FrameOfReferenceUID: 'frame' },
  });
}

/** A pane of 1 mm pixels that looks at the lesion. */
function paneOf(view, volume) {
  const { viewPlaneNormal, viewUp } = VIEWS[view];
  const right = cross(viewUp, viewPlaneNormal);
  return {
    id: 'pane',
    getVolumeId: () => volume.volumeId,
    getViewReference: () => ({}),
    getResolvedView: () => ({
      toICamera: () => ({ viewPlaneNormal, viewUp, focalPoint: LESION }),
    }),
    worldToCanvas: (point) => {
      const offset = point.map((x, a) => x - LESION[a]);
      return [100 + dot(offset, right), 100 - dot(offset, viewUp)];
    },
    canvasToWorld: ([x, y]) =>
      LESION.map((c, a) => c + right[a] * (x - 100) - viewUp[a] * (y - 100)),
  };
}

const inPane = (view, x, y) => {
  const { viewPlaneNormal, viewUp } = VIEWS[view];
  const right = cross(viewUp, viewPlaneNormal);
  return LESION.map((c, a) => c + right[a] * x + viewUp[a] * y);
};

/** Measures an ROI over five slices through the lesion. */
function measure(Tool, points, view, volume) {
  const { viewPlaneNormal, viewUp } = VIEWS[view];
  const tool = new Tool({ configuration: { storePointData: true } });
  tool.getTargetImageData = () => ({
    imageData: volume.imageData,
    dimensions: volume.dimensions,
    spacing: volume.spacing,
    hasPixelSpacing: true,
  });
  tool.isSuvScaled = () => false;
  const annotation = {
    metadata: { viewPlaneNormal, viewUp, spacingInNormal: 1 },
    data: {
      // The coordinates along the patient axis that the pane looks along.
      startCoordinate: LESION[0] - 2,
      endCoordinate: LESION[0] + 2,
      handles: { points },
      cachedStats: { projectionPoints: [] },
    },
  };
  const viewport = paneOf(view, volume);
  tool._computeProjectionPoints(annotation, volume);
  if (Tool === RectangleROIStartEndThresholdTool)
    tool._computePointsInsideVolume(annotation, volume.volumeId, volume, {
      viewport,
    });
  else
    tool._computePointsInsideVolume(annotation, volume, volume.volumeId, {
      viewport,
    });
  const { statistics, pointsInVolume } = annotation.data.cachedStats;
  return {
    planes: pointsInVolume.length,
    max: statistics.max,
    voxels: pointsInVolume.map((plane) => plane.length),
    world: pointsInVolume
      .flat()
      .map(({ pointLPS }) => Array.from(pointLPS, Math.round).join())
      .sort(),
  };
}

afterEach(() => cache.purgeCache());

const EVERY = Object.keys(VIEWS).flatMap((view) =>
  Object.keys(ACQUISITIONS).map((acquisition) => [view, acquisition])
);

describe('start/end threshold ROIs over any acquisition', () => {
  // The middle row of both ROIs lies beside the lesion, so a single line of
  // pixels misses it.
  const rectangle = (view) =>
    [
      [-6.4, 7.4],
      [6.4, 7.4],
      [-6.4, -1.4],
      [6.4, -1.4],
    ].map(([x, y]) => inPane(view, x, y));
  const circle = (view) => [inPane(view, 0.1, 4.1), inPane(view, 6.1, 4.1)];

  it.each(EVERY)(
    'the rectangle in a %s pane of a series acquired %s',
    (view, acquisition) => {
      const result = measure(
        RectangleROIStartEndThresholdTool,
        rectangle(view),
        view,
        acquire(acquisition)
      );
      expect(result.max).toBe(1000);
      expect(result.planes).toBe(5);
      result.voxels.forEach((count) => {
        // About 13 x 9 pixels on every slice, never one line.
        expect(count).toBeGreaterThanOrEqual(12 * 8);
        expect(count).toBeLessThanOrEqual(15 * 11);
      });
      expect(new Set(result.world).size).toBe(result.world.length);
    }
  );

  it.each(EVERY)(
    'the circle in a %s pane of a series acquired %s',
    (view, acquisition) => {
      const result = measure(
        CircleROIStartEndThresholdTool,
        circle(view),
        view,
        acquire(acquisition)
      );
      const axial = measure(
        CircleROIStartEndThresholdTool,
        circle('axial'),
        'axial',
        acquire('axial')
      );
      expect(result.max).toBe(1000);
      expect(result.planes).toBe(5);
      expect(result.voxels).toEqual(axial.voxels);
      expect(new Set(result.world).size).toBe(result.world.length);
    }
  );
});

describe('WholeBodySegmentTool', () => {
  /** The box in mm for grow cut, of a band over the pane from y 5 to y -5. */
  function box(view, volume, camera) {
    const tool = new WholeBodySegmentTool();
    const viewport = paneOf(view, volume);
    if (camera) viewport.getResolvedView = () => ({ toICamera: () => camera });
    const [first, last] = [5, -5].map((y) =>
      tool._getHorizontalLineWorldPoints({ viewport }, inPane(view, 0, y))
    );
    const { topLeft, bottomRight } =
      tool._getWorldBoundingBoxFromProjectedSquare(viewport, [
        first[0],
        first[1],
        last[1],
        last[0],
      ]);
    return [topLeft, bottomRight].map((p) => Array.from(p, Math.round));
  }

  it.each(EVERY)(
    'spans the body in a %s pane of a series acquired %s',
    (view, acquisition) => {
      const [low, high] = box(view, acquire(acquisition));
      const vertical = view === 'axial' ? 1 : 2;
      for (const axis of [0, 1, 2]) {
        expect([low[axis], high[axis]]).toEqual(
          axis === vertical ? [7, 17] : [0, LAST]
        );
      }
    }
  );

  it('refuses an oblique view', () => {
    const c = Math.SQRT1_2;
    const volume = acquire('axial');
    const camera = { viewPlaneNormal: [c, c, 0], viewUp: [0, 0, 1] };
    expect(() => box('coronal', volume, camera)).toThrow(
      'Non-orthogonal direction vector'
    );
  });
});

describe('voxelSliceAxis', () => {
  const { row, column } = ACQUISITIONS.coronal;
  const coronal = [...row, ...column, ...cross(row, column)];

  it('gives the axis along which the slices are stacked', () => {
    expect(voxelSliceAxis(coronal, [0, -1, 0])).toBe(2);
    expect(voxelSliceAxis(coronal, [0, 1, 0])).toBe(2);
  });

  it('gives the closest axis for a tilted view', () => {
    expect(voxelSliceAxis(coronal, [0.1, -0.3, 0.95])).toBe(1);
    expect(voxelSliceAxis(coronal, [0.9, 0.3, 0.3])).toBe(0);
  });
});
