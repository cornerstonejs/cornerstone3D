import { metaData } from '@cornerstonejs/core';
import RectangleROIStartEndThresholdTool from '../src/tools/segmentation/RectangleROIStartEndThresholdTool';
import CircleROIStartEndThresholdTool from '../src/tools/segmentation/CircleROIStartEndThresholdTool';
import RectangleROIStartEndThreshold from '../src/utilities/contours/RectangleROIStartEndThreshold';
import getStartEndProjectionPoints from '../src/utilities/planar/getStartEndProjectionPoints';
import getBoundsIJKFromRectangleAnnotations from '../src/utilities/rectangleROITool/getBoundsIJKFromRectangleAnnotations';

describe('RectangleROIStartEndThresholdTool projection points', () => {
  // Axial volume with 1 mm in-plane spacing and 2 mm slice spacing, no
  // rotation, so voxel (i, j, k) sits at world (i, j, 2k).
  const sliceSpacing = 2;
  // One image per slice: image k is at z = 2k, so ids run from z 0 to z 40.
  const imageIds = Array.from({ length: 21 }, (_, k) => `image:${k}`);
  const imageVolume = {
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    spacing: [1, 1, sliceSpacing],
    imageIds,
    imageData: {
      worldToIndex: ([x, y, z]) => [x, y, z / sliceSpacing],
      indexToWorldVec3: ([i, j, k], out) => {
        out[0] = i;
        out[1] = j;
        out[2] = k * sliceSpacing;
        return out;
      },
    },
  };

  const imagePlaneProvider = (type, imageId) => {
    if (type !== 'imagePlaneModule' || !imageId?.startsWith('image:')) {
      return;
    }
    const k = Number(imageId.slice('image:'.length));
    return { imagePositionPatient: [0, 0, k * sliceSpacing] };
  };

  beforeAll(() => {
    metaData.addProvider(imagePlaneProvider, 10000);
  });

  afterAll(() => {
    metaData.removeProvider(imagePlaneProvider);
  });

  function createAnnotation(
    startCoordinate,
    endCoordinate,
    spacingInNormal = sliceSpacing
  ) {
    // The handles are drawn on the start slice.
    return {
      metadata: {
        viewPlaneNormal: [0, 0, 1],
        spacingInNormal,
      },
      data: {
        startCoordinate,
        endCoordinate,
        cachedStats: { projectionPoints: [] },
        handles: {
          points: [
            [10, 10, startCoordinate],
            [20, 10, startCoordinate],
            [10, 20, startCoordinate],
            [20, 20, startCoordinate],
          ],
        },
      },
    };
  }

  function getSliceCoordinates(annotation) {
    const tool = new RectangleROIStartEndThresholdTool();
    tool._computeProjectionPoints(annotation, imageVolume);

    return annotation.data.cachedStats.projectionPoints.map((slice) => {
      // Every corner of a projected rectangle lies on the same slice.
      const zs = new Set(slice.map((point) => point[2]));
      expect(zs.size).toBe(1);
      return slice[0][2];
    });
  }

  it('includes the start and end slices when the end is after the start', () => {
    expect(getSliceCoordinates(createAnnotation(10, 20))).toEqual([
      10, 12, 14, 16, 18, 20,
    ]);
  });

  it('starts every projection on the start slice after a handle drag on the end slice', () => {
    // RectangleROITool._dragCallback moves the dragged corner and its two
    // neighbours to the current (end) slice.
    const annotation = createAnnotation(10, 20);
    annotation.data.handles.points.slice(1).forEach((point) => (point[2] = 20));
    expect(getSliceCoordinates(annotation)).toEqual([10, 12, 14, 16, 18, 20]);
  });

  it('bounds multiple selections with three coordinate pairs on the target grid', () => {
    const box = (first, last) => ({
      data: { handles: { points: [first, last] } },
    });
    const bounds = getBoundsIJKFromRectangleAnnotations(
      [box([10, 4, 12], [13, 15, 12]), box([3, 10, 24], [12, 21, 24])],
      { ...imageVolume, dimensions: [30, 30, imageIds.length] }
    );
    expect(bounds).toEqual([
      [3, 13],
      [4, 21],
      [6, 12],
    ]);
  });

  it('includes the end slice in the threshold bounds', () => {
    // rectangleROIThresholdVolumeByRange (TMTV) thresholds inside these bounds.
    const annotation = createAnnotation(10, 20);
    new RectangleROIStartEndThresholdTool()._computeProjectionPoints(
      annotation,
      imageVolume
    );
    const boundsIJK = getBoundsIJKFromRectangleAnnotations([annotation], {
      ...imageVolume,
      dimensions: [30, 30, imageIds.length],
    });
    expect(boundsIJK[2]).toEqual([5, 10]);
  });

  it('includes the start and end slices when the end is before the start', () => {
    expect(getSliceCoordinates(createAnnotation(20, 10))).toEqual([
      20, 18, 16, 14, 12, 10,
    ]);
  });

  it('keeps one projected rectangle when the start and end slices match', () => {
    expect(getSliceCoordinates(createAnnotation(10, 10))).toEqual([10]);
  });

  it('includes the end slice when float32 rounding shortens the distance', () => {
    // A saved annotation can hold an end coordinate that a float32 vector
    // rounded: 1001.3 becomes 1001.2999877929688, about 1.2e-5 short of one
    // 1.3 mm step from 1000.
    for (const endCoordinate of [1001.3, Math.fround(1001.3)]) {
      const slices = getSliceCoordinates(
        createAnnotation(1000, endCoordinate, 1.3)
      );
      expect(slices).toHaveLength(2);
      expect(slices[0]).toBe(1000);
      expect(slices[1]).toBeCloseTo(1001.3, 3);
    }
  });

  it('includes the end slice far from the origin with a small spacing', () => {
    // Float32 error grows with the coordinate: 10000 + 0.1 is stored as
    // 10000.099609375, about 3.9e-4 short of one 0.1 mm step.
    for (const endCoordinate of [10000.1, Math.fround(10000.1)]) {
      const slices = getSliceCoordinates(
        createAnnotation(10000, endCoordinate, 0.1)
      );
      expect(slices).toHaveLength(2);
      expect(slices[0]).toBe(10000);
      expect(slices[1]).toBeCloseTo(10000.1, 2);
    }
  });

  it('stores one image id per projection for contour export', () => {
    const annotation = createAnnotation(10, 14);
    const tool = new RectangleROIStartEndThresholdTool();
    tool._computeProjectionPoints(annotation, imageVolume);

    expect(annotation.data.cachedStats.projectionPointsImageIds).toEqual([
      'image:5',
      'image:6',
      'image:7',
    ]);
  });

  it('keeps one projection when start equals end at a large coordinate with a tiny spacing', () => {
    expect(getSliceCoordinates(createAnnotation(10000, 10000, 0.001))).toEqual([
      10000,
    ]);
  });

  it('does not add extra projections at a large coordinate with a tiny spacing', () => {
    // 10000.003 is stored in float32 as 10000.0029296875, so three 0.001 mm
    // steps give four slices.
    const slices = getSliceCoordinates(
      createAnnotation(10000, Math.fround(10000.003), 0.001)
    );
    expect(slices).toHaveLength(4);
  });

  it('exports contours when a projection lies outside the volume', () => {
    // The volume ends at z = 40, so the projection at z = 42 has no image.
    const annotation = createAnnotation(40, 42);
    const tool = new RectangleROIStartEndThresholdTool();
    tool._computeProjectionPoints(annotation, imageVolume);

    expect(annotation.data.cachedStats.projectionPointsImageIds).toEqual([
      'image:20',
      undefined,
    ]);

    const metadataProvider = {
      get: (type, imageId) =>
        type === 'sopCommonModule' && imageId
          ? { sopClassUID: '1.2.3', sopInstanceUID: imageId }
          : undefined,
    };
    const contours = RectangleROIStartEndThreshold.getContourSequence(
      annotation,
      metadataProvider
    );

    expect(contours).toHaveLength(2);
    expect(contours[0].ContourImageSequence).toEqual({
      ReferencedSOPClassUID: '1.2.3',
      ReferencedSOPInstanceUID: 'image:20',
    });
    // Contour Image Sequence is optional (Type 3), so it is left out.
    expect(contours[1]).not.toHaveProperty('ContourImageSequence');
  });

  it('keeps every propagated slice at a large coordinate with a tiny spacing', () => {
    // The end coordinate comes from _getEndCoordinate. Built in a float32
    // vec3, 10000 + 11 * 0.001 rounds to 10000.0107421875 and the last slice
    // is lost; in double precision all 12 slices are kept.
    const tool = new RectangleROIStartEndThresholdTool({
      configuration: { numSlicesToPropagate: 11 },
    });
    const endCoordinate = tool._getEndCoordinate(
      [10, 10, 10000],
      0.001,
      [0, 0, 1]
    );
    expect(endCoordinate).toBeCloseTo(10000.011, 9);

    const annotation = createAnnotation(10000, endCoordinate, 0.001);
    tool._computeProjectionPoints(annotation, imageVolume);
    expect(annotation.data.cachedStats.projectionPoints).toHaveLength(12);
  });
});

describe('CircleROIStartEndThresholdTool projection points', () => {
  it('keeps every propagated slice at a real PET coordinate', () => {
    // In float32, the distance of 10 steps of 2.027 mm from z = -812.4 is
    // 20.26995849609375, and the old loop lost the end slice.
    const tool = new CircleROIStartEndThresholdTool({
      configuration: { numSlicesToPropagate: 10 },
    });
    const worldPos = [10, 10, -812.4];
    const viewPlaneNormal = [0, 0, 1];
    const annotation = {
      metadata: { viewPlaneNormal, spacingInNormal: 2.027 },
      data: {
        startCoordinate: tool._getStartCoordinate(
          worldPos,
          2.027,
          viewPlaneNormal
        ),
        endCoordinate: tool._getEndCoordinate(worldPos, 2.027, viewPlaneNormal),
        cachedStats: {},
        handles: {
          points: [
            [10, 10, -812.4],
            [15, 10, -812.4],
          ],
        },
      },
    };
    tool._computeProjectionPoints(annotation);

    const { projectionPoints } = annotation.data.cachedStats;
    expect(projectionPoints).toHaveLength(11);
    expect(projectionPoints[0][1][2]).toBeCloseTo(-812.4 - 5 * 2.027, 9);
    expect(projectionPoints[10][0][2]).toBeCloseTo(-812.4 + 5 * 2.027, 9);
  });
});

describe('start/end threshold ROI projection points on a tilted acquisition', () => {
  // A gantry tilt of 15 degrees around the x axis: the slices are 2 mm apart
  // along the normal, which is closest to the z axis.
  const tilt = (15 * Math.PI) / 180;
  const viewPlaneNormal = [0, Math.sin(tilt), Math.cos(tilt)];
  // A unit vector in the slice plane, perpendicular to x
  const inPlane = [0, Math.cos(tilt), -Math.sin(tilt)];
  const spacingInNormal = 2;
  const click = [10, 10, 100];

  const add = (point, vector, scale) =>
    point.map((value, axis) => value + vector[axis] * scale);

  // The corners of a rectangle drawn on the start slice
  const corners = [
    click,
    add(click, [1, 0, 0], 10),
    add(click, inPlane, 10),
    add(add(click, [1, 0, 0], 10), inPlane, 10),
  ];

  function expectProjections(projectionPoints, numberOfSlices, direction) {
    expect(projectionPoints).toHaveLength(numberOfSlices);
    projectionPoints.forEach((projection, slice) => {
      projection.forEach((point, index) => {
        const expected = add(
          corners[index],
          viewPlaneNormal,
          direction * slice * spacingInNormal
        );
        point.forEach((value, axis) => {
          expect(value).toBeCloseTo(expected[axis], 9);
        });
      });
    });
  }

  function createAnnotation(startCoordinate, endCoordinate, points = corners) {
    return {
      metadata: { viewPlaneNormal, spacingInNormal },
      data: {
        startCoordinate,
        endCoordinate,
        cachedStats: {},
        handles: { points: points.map((point) => [...point]) },
      },
    };
  }

  it('keeps the end slice and the drawn position of each corner', () => {
    const tool = new RectangleROIStartEndThresholdTool({
      configuration: { numSlicesToPropagate: 10 },
    });
    const startCoordinate = tool._getStartCoordinate(click, viewPlaneNormal);
    const endCoordinate = tool._getEndCoordinate(
      click,
      spacingInNormal,
      viewPlaneNormal
    );
    // 10 slices of 2 mm along the normal change z by 19.32 mm
    expect(endCoordinate - startCoordinate).toBeCloseTo(20 * Math.cos(tilt), 9);

    const annotation = createAnnotation(startCoordinate, endCoordinate);
    tool._computeProjectionPoints(annotation, {
      imageIds: [],
      imageData: { worldToIndex: (point) => point },
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    });

    expectProjections(annotation.data.cachedStats.projectionPoints, 11, 1);
  });

  it('steps against the normal when the end is before the start', () => {
    const endCoordinate = click[2] - 20 * Math.cos(tilt);
    const annotation = createAnnotation(click[2], endCoordinate);
    annotation.data.cachedStats.projectionPoints = getStartEndProjectionPoints(
      annotation.data.handles.points,
      2,
      click[2],
      endCoordinate,
      spacingInNormal,
      viewPlaneNormal
    );

    expectProjections(annotation.data.cachedStats.projectionPoints, 11, -1);
  });

  it('starts every projection on the start slice after a corner drag on another slice', () => {
    // The dragged corner and its two neighbours are on the fourth slice.
    const points = corners.map((corner, index) =>
      index === 0 ? corner : add(corner, viewPlaneNormal, 3 * spacingInNormal)
    );
    const projectionPoints = getStartEndProjectionPoints(
      points,
      2,
      click[2],
      click[2] + 4 * Math.cos(tilt),
      spacingInNormal,
      viewPlaneNormal
    );

    expectProjections(projectionPoints, 3, 1);
  });

  it('keeps the end slice of a CircleROIStartEndThreshold annotation', () => {
    const tool = new CircleROIStartEndThresholdTool({
      configuration: { numSlicesToPropagate: 10 },
    });
    // The circle range is centred on the slice that the user drew on.
    const centre = add(click, viewPlaneNormal, 5 * spacingInNormal);
    const startCoordinate = tool._getStartCoordinate(
      centre,
      spacingInNormal,
      viewPlaneNormal
    );
    const endCoordinate = tool._getEndCoordinate(
      centre,
      spacingInNormal,
      viewPlaneNormal
    );
    const annotation = createAnnotation(startCoordinate, endCoordinate, [
      corners[0],
      corners[1],
    ]);
    tool._computeProjectionPoints(annotation);

    const { projectionPoints } = annotation.data.cachedStats;
    expect(projectionPoints).toHaveLength(11);
    const last = add(click, viewPlaneNormal, 10 * spacingInNormal);
    projectionPoints[10][0].forEach((value, axis) => {
      expect(value).toBeCloseTo(last[axis], 9);
    });
  });
});

describe('start/end threshold ROI statistics on a view tilted against the volume', () => {
  // An axis-aligned volume with 2 mm voxels, viewed with a normal 40 degrees
  // from the z axis. One slice along the normal moves z by 1.53 mm, less
  // than one voxel, so two projections can round to the same voxel slice.
  const tilt = (40 * Math.PI) / 180;
  const viewPlaneNormal = [0, Math.sin(tilt), Math.cos(tilt)];
  const spacingInNormal = 2;
  const imageData = {
    worldToIndex: (point) => point.map((value) => value / 2),
    indexToWorld: (index) => index.map((value) => value * 2),
  };

  function measure(tool, points) {
    const sliceIndexes = [];
    const measuredVoxels = [];
    tool.getTargetImageData = () => ({ imageData, metadata: {} });
    tool.isSuvScaled = () => false;
    tool.configuration.statsCalculator = {
      statsCallback: () => {},
      getStatistics: () => ({}),
    };
    const imageVolume = {
      dimensions: [100, 100, 100],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      imageData,
      metadata: { Modality: 'CT' },
      voxelManager: {
        // Visits the voxels in the bounds, as the real voxel manager does
        forEach: (callback, { boundsIJK, isInObject = () => true }) => {
          sliceIndexes.push(boundsIJK[2][0]);
          const [[iMin, iMax], [jMin, jMax], [kMin, kMax]] = boundsIJK;
          for (let k = kMin; k <= kMax; k++) {
            for (let j = jMin; j <= jMax; j++) {
              for (let i = iMin; i <= iMax; i++) {
                if (isInObject([2 * i, 2 * j, 2 * k], [i, j, k])) {
                  measuredVoxels.push(`${i},${j},${k}`);
                  callback({ pointIJK: [i, j, k] });
                }
              }
            }
          }
          return [];
        },
      },
    };
    const viewport = {
      getProperties: () => ({}),
      getActors: () => [],
      worldToCanvas: (point) => [point[0], point[1]],
      canvasToWorld: (canvas) => [canvas[0], canvas[1], 0],
    };
    // From z = 100 (voxel slice 50), 10 slices along the normal
    const projectionPoints = getStartEndProjectionPoints(
      points,
      2,
      100,
      100 + 20 * Math.cos(tilt),
      spacingInNormal,
      viewPlaneNormal
    );
    const roundedSliceIndexes = projectionPoints.map((projection) =>
      Math.round(projection[0][2] / 2)
    );
    const annotation = {
      metadata: {
        viewPlaneNormal,
        viewUp: [0, Math.cos(tilt), -Math.sin(tilt)],
        referencedImageId: 'image',
      },
      data: { handles: { points }, cachedStats: { projectionPoints } },
    };
    // The circle tool takes the volume before the target id.
    const args =
      tool instanceof CircleROIStartEndThresholdTool
        ? [annotation, imageVolume, 'volumeId:volume', { viewport }]
        : [annotation, 'volumeId:volume', imageVolume, { viewport }];
    tool._computePointsInsideVolume(...args);
    return {
      sliceIndexes,
      roundedSliceIndexes,
      measuredVoxels,
      projectionPoints,
    };
  }

  it('measures each voxel slice of a RectangleROIStartEndThreshold annotation once', () => {
    const { sliceIndexes, roundedSliceIndexes } = measure(
      new RectangleROIStartEndThresholdTool(),
      [
        [10, 10, 100],
        [20, 10, 100],
        [10, 20, 100],
        [20, 20, 100],
      ]
    );

    // Two of the 11 projections share a voxel slice with the one before.
    expect(roundedSliceIndexes).toHaveLength(11);
    expect(new Set(roundedSliceIndexes).size).toBeLessThan(11);
    expect(sliceIndexes).toEqual([...new Set(roundedSliceIndexes)]);
  });

  it('measures each voxel of a CircleROIStartEndThreshold annotation once', () => {
    // A 5 mm circle. Its centre moves in y from one projection to the next,
    // so two projections on the same voxel slice take in different voxels.
    const radius = 5;
    const { roundedSliceIndexes, measuredVoxels, projectionPoints } = measure(
      new CircleROIStartEndThresholdTool(),
      [
        [20, 20, 100],
        [20 + radius, 20, 100],
      ]
    );
    expect(new Set(roundedSliceIndexes).size).toBeLessThan(11);

    // Each voxel in the circle of any projection on its slice, as the circle
    // tool tests it (the circle has no extent along z)
    const expected = new Set();
    projectionPoints.forEach(([[x, y]], projection) => {
      const k = roundedSliceIndexes[projection];
      for (let j = 0; j < 100; j++) {
        for (let i = 0; i < 100; i++) {
          if ((2 * i - x) ** 2 + (2 * j - y) ** 2 <= radius ** 2) {
            expected.add(`${i},${j},${k}`);
          }
        }
      }
    });

    expect(measuredVoxels).toHaveLength(new Set(measuredVoxels).size);
    expect(new Set(measuredVoxels)).toEqual(expected);
  });
});
