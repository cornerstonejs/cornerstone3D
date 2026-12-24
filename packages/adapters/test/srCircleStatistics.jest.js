import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { metaData } from '@cornerstonejs/core';
import { CircleROITool } from '@cornerstonejs/tools';
import '../src/adapters/Cornerstone3D';
import {
  STATS_KEY,
  annotationOf,
  provider,
  roundTrip,
  world,
} from './helpers/srRoundTrip';

/**
 * A circle has two points, which give no plane. Its statistics need the plane
 * of the image it was drawn on, also after a reload from an SR.
 */
const spacing = [0.9, 0.7, 1];
const origin = world(0, 0);

/** The voxels that the statistics of the circle are made of. */
function measuredVoxels(annotation) {
  const voxels = [];
  const tool = new CircleROITool();
  // A reloaded annotation is recomputed for the targets of its viewport
  tool.getMeasurementTargets = () => [STATS_KEY];
  tool.getTargetImageData = (targetId) =>
    targetId === STATS_KEY && {
      dimensions: [256, 256, 1],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      origin,
      spacing,
      hasPixelSpacing: true,
      imageData: {
        worldToIndex: (point) =>
          point.map((value, axis) => (value - origin[axis]) / spacing[axis]),
      },
      metadata: { Modality: 'CT' },
      voxelManager: { getAtIJKPoint: () => 1 },
    };
  tool.configuration.statsCalculator = {
    getStatistics: () => ({ array: [] }),
    statsCallback: ({ pointIJK }) => voxels.push(pointIJK.join(',')),
  };
  tool._calculateCachedStats(
    {
      ...annotation,
      data: { ...annotation.data, cachedStats: { [STATS_KEY]: {} } },
    },
    {
      element: document.createElement('div'),
      worldToCanvas: ([x, y]) => [x, y],
      canvasToWorld: ([x, y]) => [x, y, origin[2]],
    },
    {},
    {}
  );
  return voxels.sort();
}

describe('statistics of a circle from an SR file', () => {
  beforeAll(() => metaData.addProvider(provider, 10000));
  afterAll(() => metaData.removeProvider(provider));

  it('are made of the voxels of the drawn circle', () => {
    const circle = annotationOf('CircleROI', {
      handles: { points: [world(60, 50), world(66, 50)] },
    });
    const drawn = measuredVoxels({
      ...circle,
      metadata: { ...circle.metadata, viewPlaneNormal: [0, 0, 1] },
    });
    // 91.6 mm² of voxels of 0.63 mm²
    expect(drawn.length).toBeGreaterThan(130);

    const [restored] = roundTrip('CircleROI', [circle]).annotations;
    expect(restored.metadata.viewPlaneNormal).toEqual([0, 0, 1]);
    expect(measuredVoxels(restored)).toEqual(drawn);

    // An application that copies the annotation may leave the normal out
    const { viewPlaneNormal, ...metadata } = restored.metadata;
    expect(measuredVoxels({ ...restored, metadata })).toEqual(drawn);
  });
});
