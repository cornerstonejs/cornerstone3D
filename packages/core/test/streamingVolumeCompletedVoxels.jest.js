import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import StreamingImageVolume from '../src/cache/classes/StreamingImageVolume';
import volumeTextureStore from '../src/cache/volumeTextureStore';
import VoxelManager from '../src/utilities/VoxelManager';
import ProgressiveIterator from '../src/utilities/ProgressiveIterator';
import imageRetrieveMetadataProvider from '../src/utilities/imageRetrieveMetadataProvider';
import cache from '../src/cache/cache';
import eventTarget from '../src/eventTarget';
import Events from '../src/enums/Events';
import ImageQualityStatus from '../src/enums/ImageQualityStatus';
import { registerImageLoader } from '../src/loaders/imageLoader';

/**
 * A streaming volume reads the voxels of each frame from the image that the
 * cache holds. The WADO-RS loader gives the volume its final image through an
 * iterator, a few microtasks before the cache stores that image. A reader of
 * the load callbacks or of IMAGE_VOLUME_LOADING_COMPLETED must still find
 * every frame's own voxels.
 */

const scheme = 'completed-voxels';
const width = 4;
const height = 4;
const depth = 6;

/** The value that every voxel of a frame holds. */
const valueOf = (k) => k + 1;

/**
 * Answers like the WADO-RS loader: an iterator, and its done promise. Frame 1
 * arrives last.
 */
registerImageLoader(scheme, (imageId) => {
  const k = Number(imageId.split(':').pop());
  const iterator = new ProgressiveIterator('completed-voxels');

  iterator.generate(async (it) => {
    await new Promise((resolve) => setTimeout(resolve, k === 1 ? 20 : 1));
    const scalarData = new Uint16Array(width * height).fill(valueOf(k));
    it.add(
      {
        imageId,
        width,
        height,
        rows: height,
        columns: width,
        voxelManager: VoxelManager.createImageVoxelManager({
          width,
          height,
          scalarData,
          numberOfComponents: 1,
        }),
        getPixelData: () => scalarData,
        sizeInBytes: scalarData.byteLength,
        imageQualityStatus: ImageQualityStatus.FULL_RESOLUTION,
      },
      true
    );
  });

  return { promise: iterator.getDonePromise(), cancelFn: undefined };
});

let volumeNumber = 0;

function makeVolume() {
  const volumeId = `completed-voxels-${++volumeNumber}`;
  const dimensions = [width, height, depth];
  const imageIds = Array.from(
    { length: depth },
    (_, k) => `${scheme}:${volumeId}:${k}`
  );
  const volume = new StreamingImageVolume(
    {
      volumeId,
      metadata: { FrameOfReferenceUID: 'for-1' },
      dimensions,
      spacing: [1, 1, 1],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      imageIds,
      dataType: 'Uint16Array',
      numberOfComponents: 1,
      voxelManager: VoxelManager.createImageVolumeVoxelManager({
        dimensions,
        imageIds,
        numberOfComponents: 1,
        dataType: 'Uint16Array',
      }),
    },
    {
      loadStatus: {
        loaded: false,
        loading: false,
        cancelled: false,
        callbacks: [],
      },
    }
  );

  return { volume, imageIds };
}

/** The value of each frame, or a list of the values when a frame is mixed. */
function frameValues(volume) {
  const voxels = volume.voxelManager.getCompleteScalarDataArray();
  const perFrame = width * height;

  return Array.from({ length: depth }, (_, k) => {
    const values = new Set(voxels.subarray(k * perFrame, (k + 1) * perFrame));

    return values.size === 1 ? [...values][0] : [...values];
  });
}

const expected = Array.from({ length: depth }, (_, k) => valueOf(k));

/** Loads the volume, and reads its voxels at the end of the load. */
function loadAndRead(volume) {
  return new Promise((resolve) => {
    let atCallback;

    const onCompleted = (evt) => {
      if (evt.detail.volumeId !== volume.volumeId) {
        return;
      }

      eventTarget.removeEventListener(
        Events.IMAGE_VOLUME_LOADING_COMPLETED,
        onCompleted
      );
      resolve({ atCallback, atEvent: frameValues(volume) });
    };

    eventTarget.addEventListener(
      Events.IMAGE_VOLUME_LOADING_COMPLETED,
      onCompleted
    );
    volume.load(() => {
      atCallback = frameValues(volume);
    });
  });
}

describe('A streaming volume at the end of its load', () => {
  beforeEach(() => {
    volumeTextureStore.clear();
    volumeTextureStore.setBudget(0);
  });

  afterEach(() => {
    imageRetrieveMetadataProvider.clear();
    cache.purgeCache();
  });

  it('holds the voxels of every frame when the load callbacks run and LOADING_COMPLETED fires', async () => {
    const { volume } = makeVolume();

    const { atCallback, atEvent } = await loadAndRead(volume);

    expect(atCallback).toEqual(expected);
    expect(atEvent).toEqual(expected);
  });

  it('keeps the own voxels of a frame that held a nearby copy, after a read at LOADING_COMPLETED', async () => {
    const { volume } = makeVolume();

    // Frame 0 first, and a copy of it in frame 1; then every frame.
    imageRetrieveMetadataProvider.add(volume.volumeId, {
      stages: [
        {
          id: 'first',
          positions: [0],
          nearbyFrames: [
            {
              offset: 1,
              imageQualityStatus: ImageQualityStatus.ADJACENT_REPLICATE,
            },
          ],
        },
        { id: 'rest', positions: [5, 4, 3, 2, 1] },
      ],
    });

    const { atEvent } = await loadAndRead(volume);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(atEvent).toEqual(expected);
    expect(frameValues(volume)).toEqual(expected);
  });
});
