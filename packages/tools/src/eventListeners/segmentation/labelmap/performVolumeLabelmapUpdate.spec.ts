jest.mock('@cornerstonejs/core', () => ({
  Enums: {
    Events: {
      IMAGE_VOLUME_MODIFIED: 'IMAGE_VOLUME_MODIFIED',
    },
  },
  cache: {
    getVolume: jest.fn(),
  },
  eventTarget: {},
  triggerEvent: jest.fn(),
}));

jest.mock(
  '../../../stateManagement/segmentation/helpers/labelmapSegmentationState',
  () => ({
    getOrCreateLabelmapVolume: jest.fn(),
  })
);

import { cache, eventTarget, triggerEvent } from '@cornerstonejs/core';
import { lastUnnamedChange } from '@cornerstonejs/core/utilities/sliceEditBridge';
import { getOrCreateLabelmapVolume } from '../../../stateManagement/segmentation/helpers/labelmapSegmentationState';
import { performVolumeLabelmapUpdate } from './performVolumeLabelmapUpdate';

const getVolumeMock = cache.getVolume as jest.Mock;
const getOrCreateLabelmapVolumeMock = getOrCreateLabelmapVolume as jest.Mock;
const triggerEventMock = triggerEvent as jest.Mock;

function createVolume(volumeId: string) {
  let time = 1;

  return {
    volumeId,
    imageIds: ['image-1', 'image-2', 'image-3'],
    imageData: {
      getDimensions: jest.fn(() => [16, 16, 3]),
      getMTime: () => time,
      modified: jest.fn(() => time++),
    },
    metadata: {
      FrameOfReferenceUID: 'frame-of-reference',
    },
    markFrameModified: jest.fn(),
    voxelManager: {
      invalidateCache: jest.fn(),
    },
  };
}

describe('performVolumeLabelmapUpdate', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('updates stack-backed labelmap geometry volumes', () => {
    const stackLayer = {
      labelmapId: 'stack-layer-id',
      storageKind: 'stack',
      imageIds: ['labelmap-image-1', 'labelmap-image-2'],
    };
    const volume = createVolume('stack-layer-geometry-volume');

    getOrCreateLabelmapVolumeMock.mockReturnValue(volume);

    performVolumeLabelmapUpdate({
      modifiedSlicesToUse: [1],
      representationData: {
        Labelmap: {
          labelmaps: {
            'stack-layer-id': stackLayer,
          },
        },
      },
      type: 'Labelmap' as never,
    });

    expect(getOrCreateLabelmapVolumeMock).toHaveBeenCalledWith(stackLayer);
    expect(volume.markFrameModified).toHaveBeenCalledWith(1);
    expect(volume.voxelManager.invalidateCache).toHaveBeenCalledTimes(1);
    expect(volume.imageData.modified).toHaveBeenCalledTimes(1);
    // The slices are named, so a 4D mask does not send all of them.
    expect(lastUnnamedChange(volume.imageData as never)).toBe(1);
    expect(triggerEventMock).toHaveBeenCalledWith(
      eventTarget,
      'IMAGE_VOLUME_MODIFIED',
      {
        volumeId: 'stack-layer-geometry-volume',
        FrameOfReferenceUID: 'frame-of-reference',
        numberOfFrames: 3,
        framesProcessed: 3,
      }
    );
  });

  it('renders without re-reducing when no voxel changed', () => {
    const volume = createVolume('unchanged-volume-id');

    getVolumeMock.mockReturnValue(volume);

    performVolumeLabelmapUpdate({
      modifiedSlicesToUse: [],
      representationData: {
        Labelmap: {
          volumeId: 'unchanged-volume-id',
        },
      },
      type: 'Labelmap' as never,
      voxelsUnchanged: true,
    });

    expect(volume.markFrameModified).not.toHaveBeenCalled();
    expect(volume.voxelManager.invalidateCache).not.toHaveBeenCalled();
    expect(triggerEventMock).toHaveBeenCalledWith(
      eventTarget,
      'IMAGE_VOLUME_MODIFIED',
      {
        volumeId: 'unchanged-volume-id',
        FrameOfReferenceUID: 'frame-of-reference',
        numberOfFrames: 3,
        framesProcessed: 3,
      }
    );
  });

  it('falls back to the legacy top-level labelmap volume id', () => {
    const volume = createVolume('legacy-volume-id');

    getVolumeMock.mockReturnValue(volume);

    performVolumeLabelmapUpdate({
      modifiedSlicesToUse: [],
      representationData: {
        Labelmap: {
          volumeId: 'legacy-volume-id',
        },
      },
      type: 'Labelmap' as never,
    });

    expect(getVolumeMock).toHaveBeenCalledWith('legacy-volume-id');
    expect(volume.markFrameModified).toHaveBeenCalledTimes(3);
    expect(triggerEventMock).toHaveBeenCalledWith(
      eventTarget,
      'IMAGE_VOLUME_MODIFIED',
      expect.objectContaining({
        volumeId: 'legacy-volume-id',
      })
    );
  });
});
