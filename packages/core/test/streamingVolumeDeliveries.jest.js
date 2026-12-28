import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';

jest.mock('../src/loaders/imageLoader', () => ({
  ...jest.requireActual('../src/loaders/imageLoader'),
  loadAndCacheImage: jest.fn(),
}));

import { loadAndCacheImage } from '../src/loaders/imageLoader';
import imageLoadPoolManager from '../src/requestPool/imageLoadPoolManager';
import imageRetrieveMetadataProvider from '../src/utilities/imageRetrieveMetadataProvider';
import ProgressiveRetrieveImages from '../src/loaders/ProgressiveRetrieveImages';
import cache from '../src/cache/cache';
import StreamingImageVolume from '../src/cache/classes/StreamingImageVolume';
import volumeTextureStore from '../src/cache/volumeTextureStore';
import { VoxelManager } from '../src/utilities';
import eventTarget from '../src/eventTarget';
import triggerEvent from '../src/utilities/triggerEvent';
import Events from '../src/enums/Events';
import ImageQualityStatus from '../src/enums/ImageQualityStatus';

// Only a caller that knows the quality of a delivery records it. A mark that
// refills a texture records nothing, because a record states a quality, and a
// lower record never replaces a higher one.

beforeEach(() => {
  volumeTextureStore.clear();
  volumeTextureStore.setBudget(0);
});

const dimensions = [4, 4, 4];

function makeVolume() {
  const volumeId = 'streaming-deliveries';
  const imageIds = Array.from(
    { length: dimensions[2] },
    (_, k) => `image:${volumeId}:${k}`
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
      voxelManager: VoxelManager.createScalarVolumeVoxelManager({
        dimensions,
        scalarData: new Uint16Array(4 * 4 * 4),
        numberOfComponents: 1,
      }),
    },
    {
      loadStatus: {
        loaded: false,
        loading: true,
        cancelled: false,
        callbacks: [],
      },
    }
  );

  // No rendering engine exists in these tests.

  return { volume, imageIds };
}

function recordOf(volume) {
  const composite = volume.compositeVoxelManager;

  return composite.getRegionQuality(
    composite.getRepresentation(volume.voxelGrid)
  );
}

describe('StreamingImageVolume — the record of the deliveries', () => {
  it('records no quality when an image reaches the cache before its delivery', () => {
    const { volume, imageIds } = makeVolume();

    volume.listenForCachedImages();

    // The cache adds the image before the loader calls `successCallback`.
    triggerEvent(eventTarget, Events.IMAGE_CACHE_IMAGE_ADDED, {
      image: { imageId: imageIds[1] },
    });

    expect(recordOf(volume).deliveries).toBe(0);

    volume.updateTextureAndTriggerEvents(
      1,
      imageIds[1],
      ImageQualityStatus.SUBRESOLUTION
    );

    const record = recordOf(volume);

    expect(record.deliveries).toBe(1);
    expect(record.highest).toBe(ImageQualityStatus.SUBRESOLUTION);

    volume.stopListeningForCachedImages();
  });

  it('holds the last delivery when LOADING_COMPLETED fires', () => {
    const { volume, imageIds } = makeVolume();
    let lowestAtCompletion;
    const onCompleted = () => {
      lowestAtCompletion = recordOf(volume).lowest;
    };

    volume.totalNumFrames = imageIds.length;
    // A replicate first, as a progressive load delivers it.
    volume.updateTextureAndTriggerEvents(
      3,
      imageIds[3],
      ImageQualityStatus.ADJACENT_REPLICATE
    );
    eventTarget.addEventListener(
      Events.IMAGE_VOLUME_LOADING_COMPLETED,
      onCompleted
    );
    imageIds.forEach((imageId, index) => {
      volume.updateTextureAndTriggerEvents(
        index,
        imageId,
        ImageQualityStatus.FULL_RESOLUTION
      );
    });
    eventTarget.removeEventListener(
      Events.IMAGE_VOLUME_LOADING_COMPLETED,
      onCompleted
    );

    expect(lowestAtCompletion).toBe(ImageQualityStatus.FULL_RESOLUTION);
  });

  it('records no quality when the volume is invalidated', () => {
    const { volume, imageIds } = makeVolume();

    volume.updateTextureAndTriggerEvents(
      0,
      imageIds[0],
      ImageQualityStatus.SUBRESOLUTION
    );

    volume.invalidateVolume(false);

    const record = recordOf(volume);

    // One delivery, at its own quality. The frames that never arrived stay
    // missing.
    expect(record.deliveries).toBe(1);
    expect(record.highest).toBe(ImageQualityStatus.SUBRESOLUTION);
    expect(record.missing).toBe(4 * 4 * 3);
  });
});

describe('StreamingImageVolume — cancelled progressive loads', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    imageRetrieveMetadataProvider.clear();
    cache.purgeCache();
  });

  function startLoad() {
    const { volume, imageIds } = makeVolume();
    volume.loadStatus.loading = false;
    imageRetrieveMetadataProvider.add(volume.volumeId, {
      stages: [
        {
          id: 'coarse',
          positions: [0],
          nearbyFrames: [
            {
              offset: 1,
              imageQualityStatus: ImageQualityStatus.ADJACENT_REPLICATE,
            },
          ],
        },
        { id: 'detail', positions: [0] },
      ],
    });
    const requests = [];
    jest
      .spyOn(imageLoadPoolManager, 'addRequest')
      .mockImplementation((send) => requests.push(send));
    let deliver;
    const pending = new Promise((resolve) => {
      deliver = resolve;
    });
    loadAndCacheImage.mockReturnValue(pending);
    volume.load();
    expect(requests).toHaveLength(1);
    const inFlight = requests[0]();
    return {
      volume,
      imageIds,
      requests,
      async finish() {
        deliver({
          imageId: imageIds[0],
          imageQualityStatus: ImageQualityStatus.LOSSY,
        });
        await inFlight;
        // A delivery waits until its image reaches the cache.
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
    };
  }

  it('cannot fill adjacent frames after the study has left the cache', async () => {
    const { volume, imageIds, finish } = startLoad();
    volume.cancelLoading();
    cache.purgeCache();
    await finish();
    expect(cache.getImage(imageIds[1])).toBeUndefined();
  });

  it('does not let an old decode join a restarted load of the same volume', async () => {
    const { volume, imageIds, requests, finish } = startLoad();
    volume.cancelLoading();
    volume.load();
    try {
      expect(volume.loadStatus.cancelled).toBe(false);
      expect(requests).toHaveLength(2);
      await finish();
      expect(requests).toHaveLength(2);
      expect(cache.getImage(imageIds[1])).toBeUndefined();
    } finally {
      volume.cancelLoading();
    }
  });

  it('settles when queued requests are cancelled, even before the first request runs', async () => {
    const { volume, imageIds } = makeVolume();
    const controller = new AbortController();
    const { signal } = controller;
    const requests = [];
    jest
      .spyOn(imageLoadPoolManager, 'addRequest')
      .mockImplementation((send) => requests.push(send));
    loadAndCacheImage.mockClear();
    const loader = new ProgressiveRetrieveImages({});
    const done = loader.loadImages(imageIds, volume, signal);
    expect(requests).toHaveLength(imageIds.length);
    controller.abort();
    await done;
    await requests[0]();
    expect(loadAndCacheImage).not.toHaveBeenCalled();
    await loader.loadImages(imageIds, volume, signal);
    expect(requests).toHaveLength(imageIds.length);
  });

  it('does not queue a later stage after cancellation', async () => {
    const { volume, requests, finish } = startLoad();
    volume.cancelLoading();
    await finish();
    expect(requests).toHaveLength(1);
  });
});

describe('StreamingImageVolume — a frame that fails to load', () => {
  it('reports the failed image and ends the load when the last frame fails', async () => {
    const { volume, imageIds } = makeVolume();
    const error = new Error('lost');
    const details = [];
    const onError = (evt) => details.push(evt.detail);

    volume.totalNumFrames = imageIds.length;
    imageIds.slice(0, 3).forEach((imageId, index) => {
      volume.updateTextureAndTriggerEvents(
        index,
        imageId,
        ImageQualityStatus.FULL_RESOLUTION
      );
    });
    loadAndCacheImage.mockReturnValue(Promise.reject(error));
    eventTarget.addEventListener(Events.IMAGE_LOAD_ERROR, onError);

    await volume.callLoadImage(imageIds[3], 3, {});

    eventTarget.removeEventListener(Events.IMAGE_LOAD_ERROR, onError);
    expect(details).toEqual([{ error, imageIdIndex: 3, imageId: imageIds[3] }]);
    expect(volume.loadStatus.loading).toBe(false);
    // A volume without one of its images is not loaded.
    expect(volume.loadStatus.loaded).toBe(false);
  });

  it('counts a failed frame of a progressive retrieve once', async () => {
    const { volume, imageIds } = makeVolume();
    const details = [];
    const onError = (evt) => details.push(evt.detail);

    volume.totalNumFrames = imageIds.length;
    loadAndCacheImage.mockReturnValue(Promise.reject(new Error('lost')));
    eventTarget.addEventListener(Events.IMAGE_LOAD_ERROR, onError);

    await new ProgressiveRetrieveImages({}).loadImages([imageIds[0]], volume);

    eventTarget.removeEventListener(Events.IMAGE_LOAD_ERROR, onError);
    expect(details.map(({ imageIdIndex }) => imageIdIndex)).toEqual([0]);
    // Three frames are still to come, so the load has not ended.
    expect(volume.loadStatus.loading).toBe(true);
  });
});

describe('StreamingImageVolume — the images that the cache already holds', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  /** The cache holds full images for the indices in `cached`. */
  function mockCache(imageIds, cached) {
    const held = new Set(cached.map((index) => imageIds[index]));

    jest.spyOn(cache, 'isLoaded').mockImplementation((id) => held.has(id));
    jest
      .spyOn(cache, 'getImage')
      .mockImplementation((id) => (held.has(id) ? { imageId: id } : undefined));
  }

  it('delivers the cached images in batches, so a large take-in does not stall', () => {
    jest.useFakeTimers();
    const { volume, imageIds } = makeVolume();
    let now = 0;

    mockCache(imageIds, [0, 2, 3]);
    // Each read of the clock passes the batch time, so a batch takes one image.
    jest.spyOn(performance, 'now').mockImplementation(() => (now += 10));

    volume.takeInCachedImages();

    expect(volume.getImageQuality(0)).toBe(ImageQualityStatus.FULL_RESOLUTION);
    expect(volume.getImageQuality(2)).toBeUndefined();

    jest.runAllTimers();

    expect(volume.getImageQuality(1)).toBeUndefined();
    expect(volume.getImageQuality(2)).toBe(ImageQualityStatus.FULL_RESOLUTION);
    expect(volume.getImageQuality(3)).toBe(ImageQualityStatus.FULL_RESOLUTION);
  });

  it('stops the take-in when the load is cancelled', () => {
    jest.useFakeTimers();
    const { volume, imageIds } = makeVolume();
    let now = 0;

    mockCache(imageIds, [0, 1, 2, 3]);
    jest.spyOn(performance, 'now').mockImplementation(() => (now += 10));

    volume.takeInCachedImages();
    volume.loadStatus.cancelled = true;
    jest.runAllTimers();

    expect(volume.getImageQuality(0)).toBe(ImageQualityStatus.FULL_RESOLUTION);
    expect(volume.getImageQuality(1)).toBeUndefined();
  });
});
