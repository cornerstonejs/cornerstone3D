import { beforeEach, describe, expect, it } from '@jest/globals';
import { cache, utilities, volumeLoader } from '@cornerstonejs/core';
import * as segmentation from '../src/stateManagement/segmentation';
import thresholdVolumeByRange from '../src/utilities/segmentation/thresholdVolumeByRange';

const segmentationId = 'narrowed';
const { DefaultHistoryMemo: history } = utilities.HistoryMemo;
const grid = {
  dimensions: [9, 1, 1],
  spacing: [0.7, 0.7, 2.5],
  origin: [-120.5, 35.25, 12],
  direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
};
// Segment 1 has one voxel in the range and one outside. The first is empty.
const VALUES = [150, 99, 100, 150, 200, 201, 3000, 100, 5];
const LABELS = [0, 2, 2, 2, 2, 2, 2, 1, 1];

/**
 * What replaces the thresholdSegmentationByRange of 5.x: the segment keeps its
 * voxels in the range, and nothing else changes. The function is the one of
 * the 6.0 migration guide.
 */
function keepInRange(segment, ct, lower, upper, options) {
  return segmentation.modifySegment(
    segment,
    'remove',
    ({ mask }) =>
      mask.map((inside, index) => {
        const value = Number(ct.voxelManager.getAtIndex(index));

        return inside && !(value >= lower && value <= upper) ? 1 : 0;
      }),
    options
  );
}

describe('narrowing a segment to a range of values', () => {
  let ct;
  let mask;
  const labels = () => [...mask.voxelManager.getCompleteScalarDataArray()];

  beforeEach(() => {
    segmentation.removeAllSegmentations();
    cache.purgeCache();
    history.clear();
    ct = volumeLoader.createLocalVolume('ct', {
      ...grid,
      scalarData: new Float32Array(VALUES),
    });
    mask = volumeLoader.createLocalVolume('mask', {
      ...grid,
      scalarData: new Uint8Array(LABELS),
    });
    segmentation.addSegmentations([
      {
        segmentationId,
        segments: { 1: {}, 2: {} },
        representation: { type: 'Labelmap', data: { volumeId: 'mask' } },
      },
    ]);
  });

  it.each(['all', 'none'])(
    'keeps other segments and empty voxels with overwriteMode %s',
    async (overwriteMode) => {
      const segment = segmentation.get(segmentationId).segment(2);

      expect(await keepInRange(segment, ct, 100, 200, { overwriteMode })).toBe(
        true
      );
      expect(labels()).toEqual([0, 0, 2, 2, 2, 0, 0, 1, 1]);
      expect(history.undo()).toBe(true);
      expect(labels()).toEqual(LABELS);
      expect(history.canUndo).toBe(false);
    }
  );

  it.each([
    [false, [2, 2, 2, 2, 2, 2, 2, 2, 1]],
    [true, [2, 0, 2, 2, 2, 0, 0, 2, 0]],
  ])(
    'is not what thresholdVolumeByRange does, overwrite %s',
    (overwrite, result) => {
      thresholdVolumeByRange(mask, [{ volume: ct, lower: 100, upper: 200 }], {
        segmentationId,
        segmentIndex: 2,
        overwrite,
      });

      expect(labels()).toEqual(result);
    }
  );
});
