import type { Types } from '@cornerstonejs/core';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import type { LabelmapRestoreStep } from './restoreStep';

jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');
  return {
    ...actual,
    cache: {
      getImage: jest.fn(),
      getVolume: jest.fn(),
      releaseImages: jest.fn(),
      removeVolumeLoadObject: jest.fn(),
    },
    imageLoader: {
      createAndCacheDerivedImages: jest.fn(),
    },
    volumeLoader: {
      createAndCacheDerivedLabelmapVolume: jest.fn(),
      createAndCacheVolumeFromImagesSync: jest.fn(),
    },
  };
});

jest.mock('../triggerSegmentationEvents', () => ({
  triggerSegmentationDataModified: jest.fn(),
}));

jest.mock('../getSegmentation', () => ({ getSegmentation: jest.fn() }));

import { utilities } from '@cornerstonejs/core';
import { moveSegmentToPrivateLabelmap } from './privateLabelmap';
import { moveSegmentToPrivateLabelmap as moveSegmentToNewLayer } from '../helpers/moveSegmentToPrivateLabelmap';
import { getSegmentation } from '../getSegmentation';
import { triggerSegmentationDataModified } from '../triggerSegmentationEvents';
import { getLabelmap } from './labelmapLayerStore';
import { getSegmentBinding } from './labelmapSegmentBindings';

const { cache: mockCache, imageLoader: mockImageLoader } = jest.requireMock(
  '@cornerstonejs/core'
);

function createVoxelManager(values: number[]) {
  const state = { values: [...values] };
  const voxelManager = {
    id: `vm-${Math.random()}`,
    dimensions: [values.length, 1, 1] as Types.Point3,
    forEach(
      callback: (args: {
        value: number;
        index: number;
        pointIJK: Types.Point3;
      }) => void
    ) {
      state.values.forEach((value, index) => {
        callback({ value, index, pointIJK: [index, 0, 0] });
      });
    },
    getAtIndex: (index: number) => state.values[index],
    setAtIndex: (index: number, value: number) => {
      state.values[index] = value;
    },
    getAtIJKPoint: ([i]: Types.Point3) => state.values[i],
    setAtIJKPoint: ([i]: Types.Point3, value: number) => {
      state.values[i] = value;
    },
    get values() {
      return [...state.values];
    },
  };
  return voxelManager as unknown as Types.IVoxelManager<number> & {
    values: number[];
  };
}

/**
 * layerA holds segment 1 (label 1) and segment 2 (label 2); layerB holds
 * segment 3 (label 1) - the post-overlap shape produced by a previous
 * segment move.
 */
function createSegmentation(): Segmentation {
  return {
    segmentationId: 'segmentation',
    label: 'Segmentation',
    cachedStats: {},
    activeSegmentIndex: 2,
    segments: {
      1: {
        segmentIndex: 1,
        label: 'S1',
        locked: false,
        cachedStats: {},
      },
      2: {
        segmentIndex: 2,
        label: 'S2',
        locked: false,
        cachedStats: {},
      },
      3: {
        segmentIndex: 3,
        label: 'S3',
        locked: false,
        cachedStats: {},
      },
    },
    representationData: {
      Labelmap: {
        labelmaps: {
          layerA: {
            labelmapId: 'layerA',
            storageKind: 'stack',
            imageIds: ['layerA-image'],
            labelToSegmentIndex: { 1: 1, 2: 2 },
          },
          layerB: {
            labelmapId: 'layerB',
            storageKind: 'stack',
            imageIds: ['layerB-image'],
            labelToSegmentIndex: { 1: 3 },
          },
        },
        segmentBindings: {
          1: { labelmapId: 'layerA', labelValue: 1 },
          2: { labelmapId: 'layerA', labelValue: 2 },
          3: { labelmapId: 'layerB', labelValue: 1 },
        },
      },
    },
  } as unknown as Segmentation;
}

/** Wires cache.getImage to serve the given imageId -> voxelManager map and
 *  makes derived-image creation produce the private layer's image. */
function wireImages(
  images: Record<string, ReturnType<typeof createVoxelManager>>
) {
  mockCache.getImage.mockImplementation((imageId: string) =>
    images[imageId] ? { imageId, voxelManager: images[imageId] } : undefined
  );
  mockImageLoader.createAndCacheDerivedImages.mockImplementation(() => {
    const voxelManager = createVoxelManager(
      new Array(Object.values(images)[0].values.length).fill(0)
    );
    images['private-image'] = voxelManager;
    return [{ imageId: 'private-image', voxelManager }];
  });
}

describe('overlap undo/redo bookkeeping', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('moveSegmentToPrivateLabelmap', () => {
    it('moves the segment voxels and emits a step that reverses the whole move', () => {
      const segmentation = createSegmentation();
      const layerAVoxels = createVoxelManager([1, 2, 2, 0]);
      wireImages({ 'layerA-image': layerAVoxels });

      let moveStep: LabelmapRestoreStep;
      const privateLayer = moveSegmentToPrivateLabelmap(segmentation, 2, {
        moveStepCallback: (step) => (moveStep = step),
      });

      const privateVoxels = () =>
        (
          mockCache.getImage('private-image')?.voxelManager as ReturnType<
            typeof createVoxelManager
          >
        ).values;

      // the move itself: label 2 voxels leave layerA and land as label 1 on
      // the private layer, and the binding follows
      expect(privateLayer.labelmapId).not.toBe('layerA');
      expect(layerAVoxels.values).toEqual([1, 0, 0, 0]);
      expect(privateVoxels()).toEqual([0, 1, 1, 0]);
      expect(getSegmentBinding(segmentation, 2)).toEqual({
        labelmapId: privateLayer.labelmapId,
        labelValue: 1,
      });
      expect(moveStep).toBeDefined();

      // undo: voxels return to layerA, binding restored, private layer gone
      moveStep.undo();
      expect(layerAVoxels.values).toEqual([1, 2, 2, 0]);
      expect(privateVoxels()).toEqual([0, 0, 0, 0]);
      expect(getSegmentBinding(segmentation, 2)).toEqual({
        labelmapId: 'layerA',
        labelValue: 2,
      });
      expect(
        getLabelmap(segmentation, privateLayer.labelmapId)
      ).toBeUndefined();

      // redo: the whole move replays, including re-registering the layer
      moveStep.redo();
      expect(layerAVoxels.values).toEqual([1, 0, 0, 0]);
      expect(privateVoxels()).toEqual([0, 1, 1, 0]);
      expect(getSegmentBinding(segmentation, 2)).toEqual({
        labelmapId: privateLayer.labelmapId,
        labelValue: 1,
      });
      expect(getLabelmap(segmentation, privateLayer.labelmapId)).toBe(
        privateLayer
      );

      // undo/redo stay stable across repeated cycles
      moveStep.undo();
      expect(layerAVoxels.values).toEqual([1, 2, 2, 0]);
      moveStep.redo();
      expect(privateVoxels()).toEqual([0, 1, 1, 0]);
    });

    it('does not emit a step when the segment is already alone on its layer', () => {
      const segmentation = createSegmentation();
      const moveStepCallback = jest.fn();

      const layer = moveSegmentToPrivateLabelmap(segmentation, 3, {
        moveStepCallback,
      });

      expect(layer?.labelmapId).toBe('layerB');
      expect(moveStepCallback).not.toHaveBeenCalled();
    });
  });

  describe('segmentation.helpers.moveSegmentToPrivateLabelmap', () => {
    it('moves a segment to a new layer on request, and the undo of the step before it puts it back', () => {
      const segmentation = createSegmentation();
      (getSegmentation as jest.Mock).mockReturnValue(segmentation);
      const layerAVoxels = createVoxelManager([1, 2, 2, 0]);
      wireImages({ 'layerA-image': layerAVoxels });
      const { DefaultHistoryMemo } = utilities.HistoryMemo;

      const restoreMemo = jest.fn();
      DefaultHistoryMemo.push({ restoreMemo });
      const labelmapId = moveSegmentToNewLayer('segmentation', 2);

      expect(labelmapId).not.toBe('layerA');
      expect(getSegmentBinding(segmentation, 2)).toEqual({
        labelmapId,
        labelValue: 1,
      });
      expect(layerAVoxels.values).toEqual([1, 0, 0, 0]);
      expect(triggerSegmentationDataModified).toHaveBeenCalledWith(
        'segmentation'
      );

      DefaultHistoryMemo.undo();
      expect(restoreMemo).toHaveBeenCalledTimes(1);
      expect(DefaultHistoryMemo.canUndo).toBe(false);
      expect(getSegmentBinding(segmentation, 2)).toEqual({
        labelmapId: 'layerA',
        labelValue: 2,
      });
      expect(layerAVoxels.values).toEqual([1, 2, 2, 0]);
      expect(getLabelmap(segmentation, labelmapId)).toBeUndefined();
    });
  });
});
