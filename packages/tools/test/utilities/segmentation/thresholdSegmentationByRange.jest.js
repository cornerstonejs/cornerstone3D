import { cache, volumeLoader } from '@cornerstonejs/core';
import { describe, it, expect, beforeEach } from '@jest/globals';
import thresholdSegmentationByRange from '../../../src/utilities/segmentation/thresholdSegmentationByRange';

// Patient coordinates: non-zero origin and non-unit spacing.
const origin = [-120.5, 35.25, 12];
const spacing = [0.7, 0.7, 2.5];
const direction = [1, 0, 0, 0, 1, 0, 0, 0, 1];

// One row of CT values, so the voxel index is the position in this array.
const ctValues = [-1000, 99, 100, 150, 200, 201, 3000, 100];
const dimensions = [ctValues.length, 1, 1];

const segmentationId = 'thresholdSegmentation';

let volumeCount = 0;

function createVolume(scalarData, volumeOptions = {}) {
  volumeCount++;
  return volumeLoader.createLocalVolume(`thresholdSegVolume${volumeCount}`, {
    dimensions,
    spacing,
    origin,
    direction,
    scalarData,
    ...volumeOptions,
  });
}

function labelmapValues(segmentationVolume) {
  return Array.from(
    segmentationVolume.voxelManager.getCompleteScalarDataArray()
  );
}

// A 2 x 1 x 1 volume with voxels four times as wide covers the same extent as
// the 8 x 1 x 1 segmentation, so it is not on the segmentation grid.
function createCoarseVolume(values) {
  return createVolume(new Float32Array(values), {
    dimensions: [2, 1, 1],
    spacing: [spacing[0] * 4, spacing[1], spacing[2]],
    origin: [origin[0] + spacing[0] * 1.5, origin[1], origin[2]],
  });
}

describe('thresholdSegmentationByRange', () => {
  beforeEach(() => {
    cache.purgeCache();
  });

  it('removes voxels of the segment outside the range for a volume on the segmentation grid', () => {
    const ctVolume = createVolume(new Float32Array(ctValues));
    // Segment 2 everywhere except voxel 0 (empty) and voxel 7 (segment 1).
    const segmentationVolume = createVolume(
      new Uint8Array([0, 2, 2, 2, 2, 2, 2, 1])
    );

    thresholdSegmentationByRange(
      segmentationVolume,
      2,
      [{ volume: ctVolume, lower: 100, upper: 200 }],
      0,
      segmentationId
    );

    // CT: [-1000, 99, 100, 150, 200, 201, 3000, 100]
    expect(labelmapValues(segmentationVolume)).toEqual([
      0, 0, 2, 2, 2, 0, 0, 1,
    ]);
  });

  it('thresholds the segment with a volume on a different grid', () => {
    const ctVolume = createVolume(new Float32Array(ctValues));
    const ptVolume = createCoarseVolume([5, 0.5]);
    const segmentationVolume = createVolume(
      new Uint8Array([2, 2, 2, 0, 1, 2, 2, 2])
    );

    thresholdSegmentationByRange(
      segmentationVolume,
      2,
      [
        { volume: ctVolume, lower: -Infinity, upper: Infinity },
        { volume: ptVolume, lower: 2, upper: 10 },
      ],
      1,
      segmentationId
    );

    // The first PT voxel (5) covers segmentation voxels 0-3, the second
    // (0.5) covers voxels 4-7.
    expect(labelmapValues(segmentationVolume)).toEqual([
      2, 2, 2, 0, 1, 0, 0, 0,
    ]);
  });

  it('tests each volume on the segmentation grid against its own range', () => {
    const ctVolume = createVolume(new Float32Array(ctValues));
    const ptVolume = createVolume(new Float32Array([0, 0, 0, 4, 4, 4, 4, 4]));
    const segmentationVolume = createVolume(new Uint8Array(8).fill(2));

    thresholdSegmentationByRange(
      segmentationVolume,
      2,
      [
        { volume: ctVolume, lower: 100, upper: 3000 },
        { volume: ptVolume, lower: 2, upper: 5 },
      ],
      0,
      segmentationId
    );

    expect(labelmapValues(segmentationVolume)).toEqual([
      0, 0, 0, 2, 2, 2, 2, 2,
    ]);
  });

  it('keeps the segment for an infinite range and leaves other segments alone', () => {
    const ctVolume = createVolume(new Float32Array(ctValues));
    const segmentationVolume = createVolume(
      new Uint8Array([0, 1, 2, 3, 2, 0, 2, 1])
    );

    thresholdSegmentationByRange(
      segmentationVolume,
      2,
      [{ volume: ctVolume, lower: -Infinity, upper: Infinity }],
      0,
      segmentationId
    );

    expect(labelmapValues(segmentationVolume)).toEqual([
      0, 1, 2, 3, 2, 0, 2, 1,
    ]);
  });

  it('does not keep NaN voxels or voxels for an empty range', () => {
    const ptVolume = createVolume(
      new Float32Array([NaN, 2.5, NaN, 4, 0, NaN, 3, 1])
    );
    const segmentationVolume = createVolume(new Uint8Array(8).fill(2));

    thresholdSegmentationByRange(
      segmentationVolume,
      2,
      [{ volume: ptVolume, lower: 2, upper: 5 }],
      0,
      segmentationId
    );
    expect(labelmapValues(segmentationVolume)).toEqual([
      0, 2, 0, 2, 0, 0, 2, 0,
    ]);

    thresholdSegmentationByRange(
      segmentationVolume,
      2,
      [{ volume: ptVolume, lower: 5, upper: 2 }],
      0,
      segmentationId
    );
    expect(labelmapValues(segmentationVolume)).toEqual([
      0, 0, 0, 0, 0, 0, 0, 0,
    ]);
  });
});
