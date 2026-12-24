import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

import cache from '../src/cache/cache';
import Events from '../src/enums/Events';
import RequestType from '../src/enums/RequestType';
import eventTarget from '../src/eventTarget';
import { cornerstoneStreamingImageVolumeLoader } from '../src/loaders/cornerstoneStreamingImageVolumeLoader';
import * as imageLoader from '../src/loaders/imageLoader';
import * as volumeLoader from '../src/loaders/volumeLoader';
import * as metaData from '../src/metaData';
import imageLoadPoolManager from '../src/requestPool/imageLoadPoolManager';
import imageRetrieveMetadataProvider from '../src/utilities/imageRetrieveMetadataProvider';

const { IMAGE_VOLUME_LOADING_CANCELLED } = Events;
const maxNumRequests = { ...imageLoadPoolManager.maxNumRequests };
const sliceOf = (imageId) => Number(imageId.split(':').pop());
const series = (scheme) => [0, 1, 2, 3].map((k) => `${scheme}:all:${k}`);

const provider = (type, imageId) =>
  /:all:/.test(imageId)
    ? {
        imagePlaneModule: {
          frameOfReferenceUID: 'frame',
          rows: 4,
          columns: 4,
          imageOrientationPatient: [1, 0, 0, 0, 1, 0],
          imagePositionPatient: [0, 0, sliceOf(imageId)],
          pixelSpacing: [1, 1],
        },
        imagePixelModule: {
          photometricInterpretation: 'MONOCHROME2',
          samplesPerPixel: 1,
          bitsAllocated: 16,
          bitsStored: 16,
          pixelRepresentation: 1,
        },
        generalSeriesModule: { modality: 'MR', seriesInstanceUID: 'all' },
      }[type]
    : undefined;

function queuedRequests() {
  return Object.values(imageLoadPoolManager.getRequestPool()).flatMap(
    (requestsByPriority) => Object.values(requestsByPriority).flat()
  );
}

/** Queues a load of an image, which the full pool keeps waiting. */
function queueImage(imageId, priority = 0, type = RequestType.Prefetch) {
  imageLoadPoolManager.addRequest(
    () => imageLoader.loadAndCacheImage(imageId),
    type,
    { imageId },
    priority
  );
}

describe('cancelLoadAll', () => {
  let cancelled;
  const onCancelled = (evt) => cancelled.push(evt.detail.volumeId);

  beforeEach(() => {
    cancelled = [];
    eventTarget.addEventListener(IMAGE_VOLUME_LOADING_CANCELLED, onCancelled);
    metaData.addProvider(provider, 20000);
    volumeLoader.registerVolumeLoader(
      'cornerstoneStreamingImageVolume',
      cornerstoneStreamingImageVolumeLoader
    );
    // The requests stay in the queue.
    Object.keys(maxNumRequests).forEach((type) =>
      imageLoadPoolManager.setMaxSimultaneousRequests(type, 0)
    );
  });

  afterEach(() => {
    eventTarget.removeEventListener(
      IMAGE_VOLUME_LOADING_CANCELLED,
      onCancelled
    );
    Object.entries(maxNumRequests).forEach(([type, count]) => {
      imageLoadPoolManager.clearRequestStack(type);
      imageLoadPoolManager.setMaxSimultaneousRequests(type, count);
    });
    imageRetrieveMetadataProvider.clear();
    cache.purgeCache();
    imageLoader.unregisterAllImageLoaders();
    metaData.removeProvider(provider);
  });

  /** Loads that never end, each with a cancel function of its own. */
  function registerPendingLoads(scheme) {
    const cancelFns = {};

    imageLoader.registerImageLoader(scheme, (imageId) => ({
      promise: new Promise(() => undefined),
      cancelFn: (cancelFns[imageId] = jest.fn()),
    }));

    return cancelFns;
  }

  it('cancels each queued image once, of every type and priority', () => {
    const cancelFns = registerPendingLoads('cancel');
    const imageIds = series('cancel');

    // Another consumer loads the images already.
    imageIds.forEach((imageId) => imageLoader.loadAndCacheImage(imageId));
    imageIds.forEach((imageId) => queueImage(imageId));
    queueImage(imageIds[0], 5);
    queueImage(imageIds[1], 0, RequestType.Interaction);

    imageLoader.cancelLoadAll();

    imageIds.forEach((imageId) =>
      expect(cancelFns[imageId]).toHaveBeenCalledTimes(1)
    );
    expect(queuedRequests()).toEqual([]);
  });

  it('empties the queue of images without a cancel function', async () => {
    imageLoader.registerImageLoader('nocancel', (imageId) => ({
      promise: Promise.resolve({
        imageId,
        sizeInBytes: 4,
        voxelManager: {},
      }),
    }));
    const [cached, ...missing] = series('nocancel');

    await imageLoader.loadAndCacheImage(cached);
    [cached, ...missing].forEach((imageId) => queueImage(imageId));

    expect(() => imageLoader.cancelLoadAll()).not.toThrow();
    expect(queuedRequests()).toEqual([]);
  });

  it.each([
    ['a streaming volume', false],
    ['a streaming volume that loads in stages', true],
  ])('ends the load of %s', async (_name, staged) => {
    registerPendingLoads('cancel');
    if (staged) {
      imageRetrieveMetadataProvider.add('volume', {
        stages: [{ id: 'all', retrieveType: 'default' }],
        retrieveOptions: {},
      });
    }
    const volume = await volumeLoader.createAndCacheVolume(
      'cornerstoneStreamingImageVolume:all',
      { imageIds: series('cancel') }
    );

    volume.load();
    expect(queuedRequests()).toHaveLength(4);
    expect(volume.loadStatus.loading).toBe(true);

    imageLoader.cancelLoadAll();

    expect(queuedRequests()).toEqual([]);
    expect(volume.loadStatus).toMatchObject({
      loading: false,
      cancelled: true,
    });
    expect(cancelled).toEqual([volume.volumeId]);
  });

  it('ends the load of a volume that was made from images', async () => {
    registerPendingLoads('cancel');
    const volume = volumeLoader.createAndCacheVolumeFromImagesSync(
      'fromImages',
      series('cancel')
    );

    volume.load();
    expect(queuedRequests()).toHaveLength(4);

    imageLoader.cancelLoadAll();

    expect(queuedRequests()).toEqual([]);
    expect(volume.loadStatus.loading).toBe(false);
    expect(cancelled).toEqual(['fromImages']);
  });

  it('rejects the promise of a volume that still waits for the headers of its images', async () => {
    registerPendingLoads('wadouri');
    const created = volumeLoader.createAndCacheVolume(
      'cornerstoneStreamingImageVolume:headers',
      { imageIds: series('wadouri') }
    );

    expect(queuedRequests()).toHaveLength(3);
    imageLoader.cancelLoadAll();

    await expect(created).rejects.toMatchObject({ name: 'AbortError' });
    expect(queuedRequests()).toEqual([]);
    expect(
      cache.getVolumeLoadObject('cornerstoneStreamingImageVolume:headers')
    ).toBeUndefined();
  });

  it('cancels images and volumes that wait together', async () => {
    const cancelFns = registerPendingLoads('cancel');
    const volume = await volumeLoader.createAndCacheVolume(
      'cornerstoneStreamingImageVolume:both',
      { imageIds: series('cancel') }
    );

    volume.load();
    imageLoader.loadAndCacheImage('cancel:thumbnail');
    queueImage('cancel:thumbnail', 0, RequestType.Thumbnail);

    imageLoader.cancelLoadAll();

    expect(cancelFns['cancel:thumbnail']).toHaveBeenCalledTimes(1);
    expect(cancelled).toEqual([volume.volumeId]);
    expect(queuedRequests()).toEqual([]);
  });
});
