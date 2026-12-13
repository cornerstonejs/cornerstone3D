import { metaData } from '@cornerstonejs/core';
import RectangleROIStartEndThresholdTool from '../src/tools/segmentation/RectangleROIStartEndThresholdTool';
import CircleROIStartEndThresholdTool from '../src/tools/segmentation/CircleROIStartEndThresholdTool';
import RectangleROIStartEndThreshold from '../src/utilities/contours/RectangleROIStartEndThreshold';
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
