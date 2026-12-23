import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import cache from '../src/cache/cache';
import StreamingDynamicImageVolume from '../src/cache/classes/StreamingDynamicImageVolume';
import StreamingImageVolume from '../src/cache/classes/StreamingImageVolume';
import volumeTextureStore from '../src/cache/volumeTextureStore';
import { ImageQualityStatus, RequestType } from '../src/enums';
import Events from '../src/enums/Events';
import eventTarget from '../src/eventTarget';
import * as imageLoader from '../src/loaders/imageLoader';
import * as volumeLoader from '../src/loaders/volumeLoader';
import { cornerstoneStreamingImageVolumeLoader } from '../src/loaders/cornerstoneStreamingImageVolumeLoader';
import ProgressiveRetrieveImages from '../src/loaders/ProgressiveRetrieveImages';
import * as metaData from '../src/metaData';
import { loadPlanarStackImage } from '../src/RenderingEngine/Viewports/Planar/planarStackImageLoad';
import imageLoadPoolManager from '../src/requestPool/imageLoadPoolManager';
import imageRetrieveMetadataProvider from '../src/utilities/imageRetrieveMetadataProvider';
import ProgressiveIterator from '../src/utilities/ProgressiveIterator';
import VoxelManager from '../src/utilities/VoxelManager';

// What a streaming volume says of its load, when loads are cancelled, restarted,
// refused by a full cache, ordered by the application, or shared with another
// pane. The loader answers a request only when the test says so.

const { ADJACENT_REPLICATE, SUBRESOLUTION, LOSSY, FULL_RESOLUTION } =
  ImageQualityStatus;
const BYTES = 32; // of one image: 4 by 4 voxels of 16 bits
const REDUCED = 100; // added to the voxels of a reduced image
const maxCacheSize = cache.getMaxCacheSize();
const maxNumRequests = { ...imageLoadPoolManager.maxNumRequests };
const sliceOf = (imageId) => Number(imageId.split(':').pop());
const series = (name, count) =>
  Array.from({ length: count }, (_, k) => `test:${name}:${k}`);
const settle = async () => {
  for (let i = 0; i < 4; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

/** The requests that the loader got, in order, each with its answer to give. */
let requests;
let listeners;

function makeImage(imageId, quality = FULL_RESOLUTION) {
  const reduced = quality === FULL_RESOLUTION ? 0 : REDUCED;
  const pixels = new Int16Array(16).fill(sliceOf(imageId) + 1 + reduced);

  return {
    imageId,
    imageQualityStatus: quality,
    width: 4,
    height: 4,
    rows: 4,
    columns: 4,
    numberOfComponents: 1,
    dataType: 'Int16Array',
    minPixelValue: pixels[0],
    maxPixelValue: pixels[0],
    sizeInBytes: pixels.byteLength,
    getPixelData: () => pixels,
    voxelManager: VoxelManager.createImageVoxelManager({
      width: 4,
      height: 4,
      numberOfComponents: 1,
      scalarData: pixels,
    }),
  };
}

const volumeProps = (volumeId, imageIds, depth = imageIds.length) => ({
  volumeId,
  imageIds,
  metadata: { FrameOfReferenceUID: 'frame' },
  dimensions: [4, 4, depth],
  spacing: [1, 1, 1],
  origin: [0, 0, 0],
  direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  dataType: 'Int16Array',
  numberOfComponents: 1,
});
const idle = () => ({
  loadStatus: {
    loaded: false,
    loading: false,
    cancelled: false,
    callbacks: [],
  },
});

function makeVolume(imageIds, volumeId = 'volume') {
  const volume = new StreamingImageVolume(
    volumeProps(volumeId, imageIds),
    idle()
  );

  cache.putVolumeSync(volumeId, volume);
  return volume;
}

function make4DVolume(imageIdGroups, volumeId = '4d') {
  const props = volumeProps(
    volumeId,
    imageIdGroups.flat(),
    imageIdGroups[0].length
  );
  const volume = new StreamingDynamicImageVolume(
    {
      ...props,
      imageIdGroups,
      splittingTag: 'phase',
      voxelManager: VoxelManager.createScalarDynamicVolumeVoxelManager({
        dimensions: props.dimensions,
        imageIdGroups,
        numberOfComponents: 1,
        dataType: 'Int16Array',
      }),
    },
    idle()
  );

  cache.putVolumeSync(volumeId, volume);
  return volume;
}

/** The loader of a stage named `lossy` or `sub` gives a reduced image. */
function qualityOf({ retrieveOptions } = {}) {
  if (retrieveOptions?.rangeIndex >= 0) {
    return SUBRESOLUTION;
  }
  return retrieveOptions?.imageQualityStatus ?? FULL_RESOLUTION;
}

const waiting = (imageId) =>
  requests.filter((request) => !request.over && request.imageId === imageId);

/** Answers the requests that wait now: all, or those of the given images. */
async function deliver(imageIds, answer = 'ok') {
  requests
    .filter(
      ({ over, imageId }) => !over && (imageIds ?? [imageId]).includes(imageId)
    )
    .forEach((request) => {
      request.over = true;
      request[answer]();
    });
  await settle();
}
const fail = (imageIds) => deliver(imageIds, 'fail');
const requested = () =>
  requests.map(
    ({ imageId, quality }) =>
      `${sliceOf(imageId)}${quality === FULL_RESOLUTION ? '' : ' reduced'}`
  );

function listen(event, volumeId) {
  const details = [];
  const listener = ({ detail }) => {
    if (!volumeId || detail.volumeId === volumeId) {
      details.push(detail);
    }
  };

  eventTarget.addEventListener(event, listener);
  listeners.push([event, listener]);
  return details;
}
const completed = (volumeId = 'volume') =>
  listen(Events.IMAGE_VOLUME_LOADING_COMPLETED, volumeId);

/** The own voxels of each slice, null for a slice without an image. */
function voxels(volume) {
  volume.voxelManager.invalidateCache?.();
  return Array.from({ length: volume.dimensions[2] }, (_, k) =>
    volume.voxelManager.getAtIJK(1, 1, k)
  );
}
const status = ({ loadStatus: { loaded, loading, cancelled } }) => ({
  loaded,
  loading,
  cancelled,
});
const LOADED = { loaded: true, loading: false, cancelled: false };
const LOADING = { loaded: false, loading: true, cancelled: false };
const INCOMPLETE = { loaded: false, loading: false, cancelled: false };
const CANCELLED = { loaded: false, loading: false, cancelled: true };

function useStages(stages, key = 'volume') {
  imageRetrieveMetadataProvider.add(key, {
    stages,
    retrieveOptions: {
      sub: { imageQualityStatus: SUBRESOLUTION },
      lossy: { imageQualityStatus: LOSSY },
      final: {},
    },
  });
}
const LOSSY_THEN_FINAL = [
  { id: 'lossy', retrieveType: 'lossy' },
  { id: 'final', retrieveType: 'final' },
];

/** Queues requests as an application that orders them itself does. */
function queue(loadRequests) {
  loadRequests.forEach((request) =>
    imageLoadPoolManager.addRequest(
      request.callLoadImage.bind(
        null,
        request.imageId,
        request.imageIdIndex,
        request.options
      ),
      request.requestType,
      request.additionalDetails,
      request.priority
    )
  );
}

const planes = (type, imageId) => {
  if (typeof imageId !== 'string' || !imageId.startsWith('test:')) {
    return;
  }

  return {
    imagePlaneModule: {
      rows: 4,
      columns: 4,
      rowPixelSpacing: 1,
      columnPixelSpacing: 1,
      pixelSpacing: [1, 1],
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      imagePositionPatient: [0, 0, sliceOf(imageId)],
      frameOfReferenceUID: 'frame',
      sliceThickness: 1,
    },
    imagePixelModule: {
      rows: 4,
      columns: 4,
      bitsAllocated: 16,
      bitsStored: 16,
      highBit: 15,
      samplesPerPixel: 1,
      pixelRepresentation: 1,
      photometricInterpretation: 'MONOCHROME2',
    },
    generalSeriesModule: { modality: 'MR', seriesInstanceUID: '1.2' },
    modalityLutModule: { rescaleSlope: 1, rescaleIntercept: 0 },
  }[type];
};

beforeEach(() => {
  requests = [];
  listeners = [];
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  metaData.addProvider(planes, 10000);
  imageLoader.registerImageLoader('test', (imageId, options) => {
    const quality = qualityOf(options);
    const promise = new Promise((resolve, reject) => {
      requests.push({
        imageId,
        quality,
        ok: () => resolve(makeImage(imageId, quality)),
        fail: () => reject(new Error('HTTP 500')),
      });
    });

    return { promise };
  });
});

afterEach(async () => {
  listeners.forEach(([event, listener]) =>
    eventTarget.removeEventListener(event, listener)
  );
  imageLoadPoolManager.filterRequests(() => false);
  await deliver();
  Object.assign(imageLoadPoolManager.maxNumRequests, maxNumRequests);
  cache.setMaxCacheSize(maxCacheSize);
  cache.purgeCache();
  volumeTextureStore.clear();
  imageLoader.unregisterAllImageLoaders();
  imageRetrieveMetadataProvider.clear();
  metaData.removeProvider(planes);
  jest.restoreAllMocks();
});

describe('a cancelled load', () => {
  it('counts no late failure, and loads the missing slices again', async () => {
    const imageIds = series('a', 5);
    const volume = makeVolume(imageIds);
    const ends = completed();
    const errors = listen(Events.IMAGE_LOAD_ERROR);
    const first = jest.fn();
    volume.load(first);
    await deliver(imageIds.slice(0, 3));

    volume.cancelLoading();
    await fail();

    expect(status(volume)).toEqual(CANCELLED);
    expect(ends).toHaveLength(0);
    expect(errors).toHaveLength(0);

    requests = [];
    const again = jest.fn();
    volume.load(again);
    expect(requested().sort()).toEqual(['3', '4']);
    expect(again).not.toHaveBeenCalled();
    await deliver();

    expect(voxels(volume)).toEqual([1, 2, 3, 4, 5]);
    expect(status(volume)).toEqual(LOADED);
    expect(ends).toHaveLength(1);
    expect(again.mock.calls).toEqual([
      [expect.objectContaining({ success: true, framesLoaded: 5 })],
    ]);
    // The cancel ended the first load, and with it its callback.
    expect(first).not.toHaveBeenCalled();
  });

  it('hears nothing from the requests of the load before', async () => {
    const imageIds = series('a', 2);
    const volume = makeVolume(imageIds);
    volume.load();
    volume.cancelLoading();
    volume.errorCallback(imageIds[0], true, new Error('late'));
    expect(volume.framesProcessed).toBe(0);

    // The restarted load has no request of its own yet.
    imageLoadPoolManager.setMaxSimultaneousRequests(RequestType.Prefetch, 0);
    volume.load();
    await deliver([imageIds[0]]);
    expect(volume.framesProcessed).toBe(0);
    await fail([imageIds[1]]);
    expect(volume.framesProcessed).toBe(0);
    expect(status(volume)).toEqual(LOADING);
  });

  it('takes no late image, and the restarted load joins the request in flight', async () => {
    const imageIds = series('a', 3);
    const volume = makeVolume(imageIds);
    const ends = completed();
    volume.load();
    volume.cancelLoading();
    await deliver([imageIds[0]]);
    expect(volume.getImageQuality(0)).toBeUndefined();

    volume.load();
    // The first image is in the cache, and the others are on their way.
    expect(volume.getImageQuality(0)).toBe(FULL_RESOLUTION);
    expect(requests).toHaveLength(3);
    await deliver();

    expect(ends).toHaveLength(1);
    expect(volume.framesProcessed).toBe(3);
    expect(status(volume)).toEqual(LOADED);
  });

  it('starts the count again when the same slices fail again', async () => {
    const imageIds = series('a', 5);
    const volume = makeVolume(imageIds);
    const ends = completed();
    volume.load();
    await fail([imageIds[1], imageIds[2]]);
    expect(volume.framesProcessed).toBe(2);
    volume.cancelLoading();
    expect(volume.framesProcessed).toBe(0);

    const results = [];
    volume.load((result) => results.push(result));
    await fail([imageIds[1], imageIds[2]]);
    await deliver([imageIds[0]]);

    expect(volume.framesProcessed).toBe(3);
    expect(status(volume)).toEqual(LOADING);
    expect(ends).toHaveLength(0);
    expect(results).toHaveLength(0);

    await deliver();
    expect(volume.framesProcessed).toBe(5);
    expect(ends).toHaveLength(1);
    expect(results).toEqual([
      expect.objectContaining({
        success: false,
        framesLoaded: 3,
        framesProcessed: 5,
      }),
    ]);
  });

  it('ends a load that a loader without a signal goes on with', async () => {
    const [imageId, other] = series('a', 2);
    const loads = [];
    imageRetrieveMetadataProvider.add('volume', {
      create: () => ({
        loadImages: (_, listener) => {
          loads.push(listener);
          return Promise.resolve();
        },
      }),
    });
    const volume = makeVolume([imageId, other]);
    const ends = completed();
    volume.load();
    volume.cancelLoading();
    volume.load();
    const [old, current] = loads;

    old.errorCallback(imageId, true, new Error('late'));
    old.errorCallback(other, true, new Error('late'));
    old.successCallback(imageId, makeImage(imageId));
    expect(volume.framesProcessed).toBe(0);
    expect(status(volume)).toEqual(LOADING);
    expect(ends).toHaveLength(0);

    for (const id of [imageId, other]) {
      const loading = imageLoader.loadAndCacheImage(id);
      await deliver([id]);
      current.successCallback(id, await loading);
    }
    expect(status(volume)).toEqual(LOADED);
    expect(ends).toHaveLength(1);
  });

  it('ends for a volume that left the cache, without an end of its load', async () => {
    const volume = makeVolume(series('a', 3));
    const ends = completed();
    const errors = listen(Events.IMAGE_LOAD_ERROR);
    volume.load();
    cache.removeVolumeLoadObject('volume');
    await fail();

    expect(status(volume)).toEqual(CANCELLED);
    expect(ends).toHaveLength(0);
    expect(errors).toHaveLength(0);
  });

  it('starts a 4D load again with the phases that are really there', async () => {
    const groups = [series('p1', 2), series('p2', 2)];
    const volume = make4DVolume(groups);
    const ends = completed('4d');
    const phases = listen(Events.DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED, '4d');
    volume.load();
    await deliver(groups[0]);
    volume.cancelLoading();
    await fail();
    expect(ends).toHaveLength(0);

    expect(volume.isDimensionGroupLoaded(1)).toBe(true);
    cache.removeImageLoadObject(groups[0][1], { force: true });
    // A phase without one of its images is not loaded.
    expect(volume.isDimensionGroupLoaded(1)).toBe(false);
    volume.load();
    expect(volume.isDimensionGroupLoaded(1)).toBe(false);
    await deliver();

    expect([1, 2].map((group) => volume.isDimensionGroupLoaded(group))).toEqual(
      [true, true]
    );
    expect(phases.map((detail) => detail.dimensionGroupNumber)).toEqual(
      [1, 2, 1].sort()
    );
    expect(status(volume)).toEqual(LOADED);
    expect(ends).toHaveLength(1);
  });
});

describe('what a cancelled stage leaves', () => {
  it('no longer says that a better image comes', async () => {
    const [imageId] = series('a', 1);
    useStages(LOSSY_THEN_FINAL);
    const volume = makeVolume([imageId]);
    volume.load();
    await deliver();
    expect(cache.getImage(imageId).imageQualityPending).toBe(true);

    volume.cancelLoading();
    expect(cache.getImage(imageId).imageQualityPending).toBe(false);
  });

  it('is not final for a request that finds it after one that needs no more', async () => {
    const [imageId] = series('a', 1);
    useStages(LOSSY_THEN_FINAL);
    const volume = makeVolume([imageId]);
    volume.load();
    volume.cancelLoading();
    await deliver();
    const reduced = await imageLoader.loadAndCacheImage(imageId, {
      retrieveOptions: { imageQualityStatus: LOSSY },
    });
    expect(reduced.imageQualityStatus).toBe(LOSSY);

    const final = imageLoader.loadAndCacheImage(imageId);
    await deliver();
    expect((await final).imageQualityStatus).toBe(FULL_RESOLUTION);
  });

  async function cancelDuringLossyStage(imageIds, answer = 'before') {
    useStages(LOSSY_THEN_FINAL);
    const volume = makeVolume(imageIds);
    volume.load();
    cache.removeVolumeLoadObject('volume');
    if (answer === 'before') {
      await deliver();
    }
    requests = answer === 'before' ? [] : requests;
    imageRetrieveMetadataProvider.clear();
  }

  it('is not final, so a stack gets the full images', async () => {
    const imageIds = series('a', 4);
    await cancelDuringLossyStage(imageIds);

    expect(imageIds.map((id) => cache.getImageQuality(id))).toEqual(
      imageIds.map(() => LOSSY)
    );
    expect(imageIds.some((id) => cache.isLoaded(id))).toBe(false);
    // Unfinished images count no bytes, and none says that a better one comes.
    expect(cache.getCacheSize()).toBe(0);
    expect(imageIds.some((id) => cache.getImage(id).imageQualityPending)).toBe(
      false
    );

    const loading = imageLoader.loadAndCacheImage(imageIds[2]);
    expect(requested()).toEqual(['2']);
    await deliver();
    expect((await loading).imageQualityStatus).toBe(FULL_RESOLUTION);
  });

  it('is not final when the stack asks before it arrives', async () => {
    const imageIds = series('a', 3);
    await cancelDuringLossyStage(imageIds, 'after');
    const shown = [];
    const loading = loadPlanarStackImage({
      imageIds,
      imageIdIndex: 1,
      onImage: (image) => shown.push(image.imageQualityStatus),
    });
    await deliver();
    await deliver();
    await loading;

    expect(shown).toEqual([FULL_RESOLUTION]);
    expect(cache.getImageQuality(imageIds[1])).toBe(FULL_RESOLUTION);
    expect(cache.isLoaded(imageIds[1])).toBe(true);
    expect(cache.isLoaded(imageIds[0])).toBe(false);
  });

  it('is not final when the iterator of the loader ends before the cache has the image', async () => {
    const [imageId] = series('late', 1);
    let store;
    imageLoader.registerImageLoader('test', () => {
      const image = makeImage(imageId, LOSSY);
      const iterator = new ProgressiveIterator('early');
      const promise = new Promise((resolve) => (store = () => resolve(image)));
      iterator.add(image, true);
      return { promise: Object.assign(promise, { iterator }) };
    });
    useStages(LOSSY_THEN_FINAL);
    const volume = makeVolume([imageId]);
    volume.load();
    volume.cancelLoading();
    await settle();
    store();
    await settle();

    expect(cache.getImageQuality(imageId)).toBe(LOSSY);
    expect(cache.isLoaded(imageId)).toBe(false);
  });

  it('completes in a volume without stages', async () => {
    const imageIds = series('a', 4);
    await cancelDuringLossyStage(imageIds);
    const volume = makeVolume(imageIds, 'plain');
    const callback = jest.fn();
    volume.load(callback);
    await deliver();

    expect(voxels(volume)).toEqual([1, 2, 3, 4]);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(status(volume)).toEqual(LOADED);
  });

  it('is loaded again by a volume that is made from the images', async () => {
    volumeLoader.registerVolumeLoader(
      'cornerstoneStreamingImageVolume',
      cornerstoneStreamingImageVolumeLoader
    );
    volumeLoader.registerUnknownVolumeLoader(
      cornerstoneStreamingImageVolumeLoader
    );
    const imageIds = series('a', 24);
    // The first images of the stages, and copies of them around each.
    imageLoadPoolManager.setMaxSimultaneousRequests(RequestType.Thumbnail, 2);
    imageLoadPoolManager.setMaxSimultaneousRequests(RequestType.Prefetch, 2);
    imageRetrieveMetadataProvider.add(
      'volume',
      ProgressiveRetrieveImages.coarseInterleavedRetrieveStages
    );
    const staged = makeVolume(imageIds);
    staged.load();
    requests = requests.slice();
    await deliver();
    cache.removeVolumeLoadObject('volume');
    await deliver();
    const copies = imageIds.filter(
      (id) => cache.getImageQuality(id) < SUBRESOLUTION
    );
    expect(copies.length).toBeGreaterThan(10);
    imageRetrieveMetadataProvider.clear();
    Object.assign(imageLoadPoolManager.maxNumRequests, maxNumRequests);

    requests = [];
    const volume = await volumeLoader.createAndCacheVolumeFromImages(
      'fromImages',
      imageIds
    );
    const callback = jest.fn();
    volume.load(callback);
    expect(requests.map(({ imageId }) => imageId).sort()).toEqual(
      copies.slice().sort()
    );
    await deliver();

    expect(voxels(volume)).toEqual(imageIds.map((_, k) => k + 1));
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('needs no request when every image is final', async () => {
    const imageIds = series('a', 3);
    imageIds.forEach((id) => cache.putImageSync(id, makeImage(id)));
    const volume = await volumeLoader.createAndCacheVolumeFromImages(
      'fromImages',
      imageIds
    );

    expect(volume).not.toBeInstanceOf(StreamingImageVolume);
    expect(voxels(volume)).toEqual([1, 2, 3]);
    expect(requests).toHaveLength(0);
  });
});

describe('the requests of a volume', () => {
  it('change nothing when they are only looked at', async () => {
    const volume = makeVolume(series('a', 3));
    const before = { ...volume.loadStatus };
    expect(volume.getImageLoadRequests(0)).toHaveLength(3);
    expect(volume.loadStatus).toEqual(before);

    const callback = jest.fn();
    volume.load(callback);
    await deliver();
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('leave a loaded volume loaded, also when they run', async () => {
    const volume = makeVolume(series('a', 3));
    const ends = completed();
    volume.load();
    await deliver();
    requests = [];

    queue(volume.getImageLoadRequests(0));
    volume.loadImages();
    await settle();

    expect(status(volume)).toEqual(LOADED);
    expect(requests).toHaveLength(0);
    expect(ends).toHaveLength(1);
    const callback = jest.fn();
    volume.load(callback);
    expect(callback.mock.calls).toEqual([
      [expect.objectContaining({ success: true, framesLoaded: 3 })],
    ]);
  });

  it('fill a volume whose load was cancelled', async () => {
    const volume = makeVolume(series('a', 4));
    const ends = completed();
    volume.load();
    volume.cancelLoading();

    queue(volume.getImageLoadRequests(5));
    const callback = jest.fn();
    volume.load(callback);
    expect(status(volume)).toEqual(LOADING);
    await deliver();

    expect(voxels(volume)).toEqual([1, 2, 3, 4]);
    expect(status(volume)).toEqual(LOADED);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(ends).toHaveLength(1);
  });

  it('load in the order of the application, and a mount adds nothing', async () => {
    imageLoadPoolManager.setMaxSimultaneousRequests(RequestType.Prefetch, 1);
    const volume = makeVolume(series('a', 4));
    // Stages of a volume must not start beside the requests of the application.
    useStages(LOSSY_THEN_FINAL);
    const order = [2, 0, 3, 1];
    const all = volume.getImageLoadRequests(0);
    queue(order.map((index) => all[index]));
    const callback = jest.fn();
    volume.load(callback);
    volume.load();
    expect(volume.isLoadingProgressively()).toBe(false);
    for (let i = 0; i < 4; i++) {
      await deliver();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    expect(requested()).toEqual(['2', '0', '3', '1']);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('are joined by a mount while all of them still wait', async () => {
    const volume = makeVolume(series('a', 3));
    useStages(LOSSY_THEN_FINAL);
    imageLoadPoolManager.setMaxSimultaneousRequests(RequestType.Prefetch, 0);
    queue(volume.getImageLoadRequests(0));
    const addRequest = jest.spyOn(imageLoadPoolManager, 'addRequest');
    volume.load();
    Object.assign(imageLoadPoolManager.maxNumRequests, maxNumRequests);
    volume.load();
    expect(addRequest).not.toHaveBeenCalled();
    imageLoadPoolManager.addRequest(() => undefined, RequestType.Prefetch, {});
    volume.load();
    // Now all of them run, and none is queued again.
    expect(addRequest).toHaveBeenCalledTimes(1);
    expect(requested()).toEqual(['0', '1', '2']);
    await deliver();
    expect(status(volume)).toEqual(LOADED);
  });

  it('load nothing for a volume that was made loaded, or that left the cache', async () => {
    const [imageId, other] = series('a', 2);
    const made = makeVolume([imageId], 'made');
    made.loadStatus.loaded = true;
    queue(made.getImageLoadRequests(0));
    const gone = makeVolume([other], 'gone');
    cache.removeVolumeLoadObject('gone');
    gone.callLoadImage(other, 0, {});
    await settle();

    expect(requests).toHaveLength(0);
    expect(status(made)).toEqual(LOADED);
    expect(gone.loadStatus.loading).toBe(false);
  });

  it('keep the load going when a failed frame is asked for again', async () => {
    const imageIds = series('a', 2);
    const volume = makeVolume(imageIds);
    const ends = completed();
    const callback = jest.fn();
    volume.load(callback);
    await fail([imageIds[0]]);
    queue([volume.getImageLoadRequests(0)[0]]);
    await deliver([imageIds[1]]);
    expect(status(volume)).toEqual(LOADING);
    await deliver();

    expect(ends).toHaveLength(1);
    expect(callback.mock.calls).toEqual([
      [expect.objectContaining({ success: true })],
    ]);
  });

  it('leave the frames that they do not cover to the mount', async () => {
    const volume = makeVolume(series('a', 5));
    queue([1, 3].map((index) => volume.getImageLoadRequests(0)[index]));
    expect(requested()).toEqual(['1', '3']);
    const callback = jest.fn();
    volume.load(callback);
    expect(requested().sort()).toEqual(['0', '1', '2', '3', '4']);
    await deliver();

    expect(callback).toHaveBeenCalledTimes(1);
    expect(status(volume)).toEqual(LOADED);
  });

  it('start no load after a cancel that came later, in the pool or not', async () => {
    imageLoadPoolManager.setMaxSimultaneousRequests(RequestType.Prefetch, 0);
    const volume = makeVolume(series('a', 3));
    const [kept, ...queued] = volume.getImageLoadRequests(0);
    const cancels = listen(Events.IMAGE_VOLUME_LOADING_CANCELLED, 'volume');
    queue(queued);
    volume.cancelLoading();
    expect(cancels).toHaveLength(1);
    Object.assign(imageLoadPoolManager.maxNumRequests, maxNumRequests);

    kept.callLoadImage(kept.imageId, kept.imageIdIndex, kept.options);
    imageLoadPoolManager.addRequest(() => undefined, RequestType.Prefetch, {});
    await settle();

    expect(requests).toHaveLength(0);
    expect(status(volume)).toEqual(CANCELLED);
    volume.load();
    await deliver();
    expect(status(volume)).toEqual(LOADED);
  });

  it('of a newer volume with the same id stay when the older one is destroyed', async () => {
    const older = makeVolume(series('a', 2));
    cache.removeVolumeLoadObject('volume');
    imageLoadPoolManager.setMaxSimultaneousRequests(RequestType.Prefetch, 0);
    const newer = makeVolume(series('b', 2));
    newer.load();
    older.destroy();
    Object.assign(imageLoadPoolManager.maxNumRequests, maxNumRequests);
    imageLoadPoolManager.addRequest(() => undefined, RequestType.Prefetch, {});
    await deliver();

    expect(status(newer)).toEqual(LOADED);
  });

  it.each(['fail', 'ok'])(
    'decide on a frame only when no other request of it runs (%s)',
    async (answer) => {
      const [imageId] = series('a', 1);
      const volume = makeVolume([imageId]);
      const ends = completed();
      const errors = listen(Events.IMAGE_LOAD_ERROR);
      const [request] = volume.getImageLoadRequests(0);
      volume.load();
      // The entry goes, so the next request reaches the loader beside the first,
      // whose image the cache does not take any more.
      cache.removeImageLoadObject(imageId, { force: true });
      queue([request]);
      expect(requests).toHaveLength(2);
      const [first] = requests;
      first.over = true;
      first[answer]();
      await settle();
      expect(status(volume)).toEqual(LOADING);
      await deliver();

      expect(errors).toHaveLength(0);
      expect(ends).toHaveLength(1);
      expect(status(volume)).toEqual(LOADED);
    }
  );

  it('bring a frame that failed or left the cache in the same load', async () => {
    imageLoadPoolManager.setMaxSimultaneousRequests(RequestType.Prefetch, 3);
    const imageIds = series('a', 3);
    const volume = makeVolume(imageIds);
    const ends = completed();
    const callback = jest.fn();
    volume.load(callback);
    // No slot is free, so these wait.
    queue(volume.getImageLoadRequests(5));
    requests
      .filter(({ imageId }) => imageId !== imageIds[2])
      .forEach((request) => {
        request.over = true;
        request[request.imageId === imageIds[0] ? 'fail' : 'ok']();
      });
    // Before the pool takes the next requests.
    for (let i = 0; i < 20; i++) {
      await Promise.resolve();
    }
    expect(volume.framesProcessed).toBe(2);
    cache.removeImageLoadObject(imageIds[1], { force: true });
    imageLoadPoolManager.setMaxSimultaneousRequests(RequestType.Prefetch, 0);
    await deliver([imageIds[2]]);
    expect(ends).toHaveLength(0);
    expect(status(volume)).toEqual(LOADING);

    imageLoadPoolManager.setMaxSimultaneousRequests(RequestType.Prefetch, 3);
    imageLoadPoolManager.addRequest(() => undefined, RequestType.Prefetch, {});
    await deliver();
    expect(callback.mock.calls).toEqual([
      [expect.objectContaining({ success: true })],
    ]);
    expect(voxels(volume)).toEqual([1, 2, 3]);
    expect(ends).toHaveLength(1);
  });

  it('leave the verdict on a frame to the stages of a load that they join', async () => {
    const imageIds = series('a', 2);
    useStages(LOSSY_THEN_FINAL);
    const volume = makeVolume(imageIds);
    const ends = completed();
    const errors = listen(Events.IMAGE_LOAD_ERROR);
    volume.load();
    const [request] = volume.getImageLoadRequests(0);
    cache.removeImageLoadObject(imageIds[0], { force: true });
    queue([request]);
    // The request of the application is the last one that the loader got.
    const own = requests.at(-1);
    own.over = true;
    own.fail();
    await settle();
    expect(errors).toHaveLength(0);
    await deliver();
    await deliver();

    expect(errors).toHaveLength(0);
    expect(ends).toHaveLength(1);
    expect(status(volume)).toEqual(LOADED);
  });

  it('count a frame once when two of them ask for it', async () => {
    const imageIds = series('a', 2);
    const volume = makeVolume(imageIds);
    const ends = completed();
    const errors = listen(Events.IMAGE_LOAD_ERROR);
    volume.load();
    queue(volume.getImageLoadRequests(0));
    await fail([imageIds[0]]);
    expect(errors).toHaveLength(1);
    expect(volume.framesProcessed).toBe(1);
    await deliver();

    expect(ends).toHaveLength(1);
    expect(status(volume)).toEqual(INCOMPLETE);
  });
});

describe('an incomplete load', () => {
  it('ends without success when any slice failed, and not only the last one', async () => {
    const imageIds = series('a', 3);
    const volume = makeVolume(imageIds);
    const ends = completed();
    const results = [];
    volume.load((result) => results.push(result));
    await fail([imageIds[0]]);
    await deliver();

    expect(ends).toHaveLength(1);
    expect(status(volume)).toEqual(INCOMPLETE);
    expect(results).toEqual([
      expect.objectContaining({
        success: false,
        framesLoaded: 2,
        framesProcessed: 3,
      }),
    ]);

    // The server answers again, and a callback can ask at once.
    requests = [];
    volume.load(({ success }) => {
      results.push(success);
      if (!success) {
        volume.load((next) => results.push(next.success));
      }
    });
    expect(requested()).toEqual(['0']);
    await fail();
    expect(status(volume)).toEqual(LOADING);
    await deliver();
    expect(results.slice(1)).toEqual([false, true]);
    expect(voxels(volume)).toEqual([1, 2, 3]);
    expect(status(volume)).toEqual(LOADED);
  });

  it('ends when the best image that the requests ask for is reduced', async () => {
    imageRetrieveMetadataProvider.add('volume', {
      retrieveOptions: { default: { imageQualityStatus: LOSSY } },
    });
    const groups = [series('p1', 2), series('p2', 2)];
    const volume = make4DVolume(groups);
    const callback = jest.fn();
    volume.load(callback);
    await deliver();

    expect(callback.mock.calls).toEqual([
      [expect.objectContaining({ success: false, framesLoaded: 0 })],
    ]);
    expect(status(volume)).toEqual(INCOMPLETE);
    // The reduced picture stays.
    expect(voxels(volume)).toEqual([1 + REDUCED, 2 + REDUCED]);
  });

  it.each([
    ['a final option', { fast: { imageQualityStatus: LOSSY }, final: {} }],
    [
      'a last byte range',
      { fast: { rangeIndex: 0 }, final: { rangeIndex: -1 } },
    ],
    ['reduced options alone', { fast: { rangeIndex: 0 } }],
  ])(
    'does not come from %s of a staged configuration without a default',
    async (_, retrieveOptions) => {
      imageRetrieveMetadataProvider.add('volume', { retrieveOptions });
      const volume = make4DVolume([series('p1', 2), series('p2', 2)]);
      volume.load();
      await deliver();

      expect(status(volume)).toEqual(LOADED);
      expect(voxels(volume)).toEqual([1, 2]);
    }
  );

  it.each(['before', 'after'])(
    'reports an image that somebody removed %s its delivery',
    async (when) => {
      const imageIds = series('a', 3);
      const volume = makeVolume(imageIds);
      const results = [];
      volume.load(({ success }) => results.push(success));
      if (when === 'after') {
        await deliver([imageIds[1]]);
      }
      cache.removeImageLoadObject(imageIds[1], { force: true });
      await deliver();
      expect(status(volume)).toEqual(INCOMPLETE);
      expect(results).toEqual([false]);

      volume.load();
      await deliver();
      expect(voxels(volume)).toEqual([1, 2, 3]);
      expect(status(volume)).toEqual(LOADED);
    }
  );

  it('does not end between a reduced step of a loader and its final image', async () => {
    const [imageId] = series('steps', 1);
    let finish;
    imageLoader.registerImageLoader('test', () => {
      const iterator = new ProgressiveIterator('steps');
      iterator.generate(async (it) => {
        await new Promise((resolve) => (finish = resolve));
        it.add(makeImage(imageId, LOSSY));
        // The final image follows before the volume has seen the first step.
        await Promise.resolve();
        it.add(makeImage(imageId), true);
      });
      return { promise: iterator.getDonePromise() };
    });
    const volume = makeVolume([imageId]);
    const errors = listen(Events.IMAGE_LOAD_ERROR);
    const ends = completed();
    const results = [];
    volume.load(({ success }) => results.push(success));
    finish();
    await settle();

    expect(errors).toHaveLength(0);
    expect(ends).toHaveLength(1);
    expect(results).toEqual([true]);
  });

  it('does not take the lossy image of another pane for its own final one', async () => {
    const [imageId] = series('a', 1);
    const volume = makeVolume([imageId]);
    const results = [];
    volume.load(({ success }) => results.push(success));
    const [own] = requests;
    cache.removeImageLoadObject(imageId, { force: true });
    void imageLoader.loadAndCacheImage(imageId, {
      retrieveOptions: { imageQualityStatus: LOSSY },
    });
    const lossy = requests.at(-1);
    lossy.over = true;
    lossy.ok();
    await settle();
    own.over = true;
    own.ok();
    await settle();

    expect(cache.getImageQuality(imageId)).toBe(LOSSY);
    expect(results).toEqual([false]);
    expect(status(volume)).toEqual(INCOMPLETE);
  });

  it('counts what is there when the requests of the application restart it', async () => {
    const imageIds = series('a', 3);
    const volume = makeVolume(imageIds);
    const ends = completed();
    volume.load();
    await deliver(imageIds.slice(0, 2));
    volume.cancelLoading();
    await deliver();
    cache.removeImageLoadObject(imageIds[0], { force: true });
    requests = [];

    queue(volume.getImageLoadRequests(5));
    expect(volume.framesLoaded).toBe(1);
    await deliver();
    // One image comes from the loader, and the others from the cache.
    expect(requested()).toEqual(['0']);
    expect(ends).toHaveLength(1);
    expect(status(volume)).toEqual(LOADED);
    expect(voxels(volume)).toEqual([1, 2, 3]);
  });

  it('reports a removed image that another pane asks for again', async () => {
    const imageIds = series('a', 2);
    const volume = makeVolume(imageIds);
    const results = [];
    volume.load(({ success }) => results.push(success));
    await deliver([imageIds[0]]);
    cache.removeImageLoadObject(imageIds[0], { force: true });
    expect(volume.getVoxelQuality().missing).toBe(2 * 16);
    const stack = imageLoader.loadAndCacheImage(imageIds[0]);
    await deliver([imageIds[1]]);
    expect(results).toEqual([false]);

    await deliver();
    await stack;
    volume.load(({ success }) => results.push(success));
    expect(results).toEqual([false, true]);
  });

  it.each(['plain', 'staged'])(
    'ends when the loader throws for a slice, and a %s volume can load it later',
    async (kind) => {
      const imageIds = series('ct', 4);
      const isBroken = jest.fn(() => true);
      imageLoader.registerImageLoader('test', (imageId) => {
        if (sliceOf(imageId) === 2 && isBroken()) {
          throw new Error('no metadata');
        }
        return { promise: Promise.resolve(makeImage(imageId)) };
      });
      if (kind === 'staged') {
        imageRetrieveMetadataProvider.add(
          'volume',
          ProgressiveRetrieveImages.sequentialRetrieveStages
        );
      }
      const volume = makeVolume(imageIds);
      const ends = completed();
      const results = [];
      const load = async () => {
        volume.load(({ success }) => results.push(success));
        await settle();
        await settle();
      };

      await load();
      expect(volume.loadStatus).toMatchObject({
        loaded: false,
        loading: false,
      });
      isBroken.mockReturnValue(false);
      await load();

      expect(results).toEqual([false, true]);
      expect(ends).toHaveLength(2);
      expect(volume.loadStatus.loaded).toBe(true);
      expect(volume.voxelManager.getAtIJK(1, 1, 2)).toBe(3);
    }
  );

  it('is found again when an image left a loaded volume', async () => {
    const imageIds = series('a', 3);
    const volume = makeVolume(imageIds);
    volume.load();
    await deliver();
    expect(volume.getVoxelQuality().missing).toBe(0);
    cache.removeImageLoadObject(imageIds[1], { force: true });
    requests = [];

    const callback = jest.fn();
    volume.load(callback);
    expect(requested()).toEqual(['1']);
    expect(callback).not.toHaveBeenCalled();
    expect(volume.getVoxelQuality().missing).toBe(16);
    await deliver();
    expect(volume.getVoxelQuality().missing).toBe(0);
    expect(callback).toHaveBeenCalledTimes(1);
  });
});

describe('a cache without room', () => {
  it('fails the slices it refuses, and gives them once it has room', async () => {
    cache.setMaxCacheSize(2 * BYTES);
    const imageIds = series('a', 4);
    const volume = makeVolume(imageIds);
    const errors = listen(Events.IMAGE_LOAD_ERROR);
    const results = [];
    const load = () => volume.load(({ success }) => results.push(success));
    load();
    await deliver();

    expect(errors).toHaveLength(2);
    expect(status(volume)).toEqual(INCOMPLETE);
    expect(results).toEqual([false]);

    // Without room, the images are not fetched to be refused again.
    requests = [];
    load();
    expect(requests).toHaveLength(0);
    expect(results).toEqual([false, false]);

    cache.setMaxCacheSize(maxCacheSize);
    load();
    expect(requests).toHaveLength(2);
    await deliver();
    expect(results).toEqual([false, false, true]);
    expect(voxels(volume)).toEqual([1, 2, 3, 4]);
    expect(status(volume)).toEqual(LOADED);
  });

  it('notices a refusal during requests that the application ordered, also twice', async () => {
    cache.setMaxCacheSize(BYTES);
    const volume = makeVolume(series('a', 2));
    queue(volume.getImageLoadRequests(0));
    queue(volume.getImageLoadRequests(0));
    await deliver();

    expect(volume.framesLoaded).toBe(1);
    expect(status(volume)).toEqual(INCOMPLETE);
  });

  it('gets no copies of an image that it refused', async () => {
    const imageIds = series('a', 4);
    useStages([
      {
        id: 'first',
        positions: [0],
        retrieveType: 'final',
        nearbyFrames: [
          { offset: 1, imageQualityStatus: ADJACENT_REPLICATE },
          { offset: 2, imageQualityStatus: ADJACENT_REPLICATE },
        ],
      },
      { id: 'rest', positions: [1, 2, 3], retrieveType: 'final' },
    ]);
    const volume = makeVolume(imageIds);
    volume.load();
    cache.setMaxCacheSize(1);
    await deliver([imageIds[0]]);

    expect(imageIds.map((id) => cache.getImage(id))).toEqual(
      imageIds.map(() => undefined)
    );
    expect(volume.getImageQuality(1)).toBeUndefined();

    // The same images with room: the copies show until the own ones arrive.
    volume.cancelLoading();
    await deliver();
    cache.setMaxCacheSize(maxCacheSize);
    volume.load();
    await deliver([imageIds[0]]);
    expect(volume.getImageQuality(1)).toBe(ADJACENT_REPLICATE);
    expect(voxels(volume).slice(0, 3)).toEqual([1, 1, 1]);
    await deliver();
    expect(voxels(volume)).toEqual([1, 2, 3, 4]);
  });
});

describe('a refused slice that holds the copy of a neighbour', () => {
  it('fails, whichever of the two arrives first', async () => {
    const imageIds = series('a', 2);
    useStages([
      {
        id: 'first',
        positions: [0],
        retrieveType: 'final',
        nearbyFrames: [{ offset: 1, imageQualityStatus: ADJACENT_REPLICATE }],
      },
      { id: 'second', positions: [1], retrieveType: 'final' },
    ]);
    const volume = makeVolume(imageIds);
    const results = [];
    volume.load(({ success }) => results.push(success));
    // The cache takes one of the two images, which come together.
    cache.setMaxCacheSize(BYTES);
    const [first, second] = requests;
    first.over = second.over = true;
    first.ok();
    second.ok();
    await settle();

    expect(results).toEqual([false]);
    expect(status(volume)).toEqual(INCOMPLETE);
    expect(volume.framesLoaded).toBe(1);
    // The copy stays until the cache has room for the own image.
    expect(voxels(volume)).toEqual([1, 1]);
    cache.setMaxCacheSize(maxCacheSize);
    volume.load();
    await deliver();
    expect(voxels(volume)).toEqual([1, 2]);
    expect(status(volume)).toEqual(LOADED);
  });
});

describe('an image that several panes load', () => {
  const openStack = (imageIds, imageIdIndex, shown = []) => {
    void loadPlanarStackImage({
      imageIds,
      imageIdIndex,
      onImage: (image) => shown.push(image.imageQualityStatus),
      onError: ({ error }) => shown.push(error.message),
    });
    return shown;
  };

  it('completes a volume that joined the lossy stage of a stack', async () => {
    const imageIds = series('a', 3);
    useStages(LOSSY_THEN_FINAL, 'stack');
    const shown = openStack(imageIds, 1);
    const volume = makeVolume(imageIds, 'plain');
    const ends = completed('plain');
    const callback = jest.fn();
    volume.load(callback);
    await deliver();
    // The volume shows the reduced image, and is still loading.
    expect(volume.getImageQuality(1)).toBe(LOSSY);
    expect(status(volume)).toEqual(LOADING);
    await deliver();

    expect(shown).toEqual([LOSSY]);
    expect(voxels(volume)).toEqual([1, 2, 3]);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(ends).toHaveLength(1);
    // The panes share the final request too.
    expect(requested().filter((name) => name.startsWith('1'))).toEqual([
      '1 reduced',
      '1',
    ]);
  });

  it('completes a 4D volume and its phase', async () => {
    const groups = [series('p1', 3), series('p2', 3)];
    useStages(LOSSY_THEN_FINAL, 'stack');
    openStack(groups[0], 1);
    const volume = make4DVolume(groups);
    const callback = jest.fn();
    volume.load(callback);
    await deliver();
    expect(volume.isDimensionGroupLoaded(1)).toBe(false);
    await deliver();

    expect(callback).toHaveBeenCalledTimes(1);
    expect([1, 2].map((group) => volume.isDimensionGroupLoaded(group))).toEqual(
      [true, true]
    );
  });

  it.each([
    ['the last stage of another volume', [{ id: 'final' }]],
    ['a lossy stage in the way of a final one', LOSSY_THEN_FINAL],
  ])('completes %s', async (_, stages) => {
    const imageIds = series('a', 2);
    useStages(
      [{ id: 'sub', retrieveType: 'sub' }, ...LOSSY_THEN_FINAL],
      'first'
    );
    useStages(stages, 'second');
    const volumes = ['first', 'second'].map((id) => makeVolume(imageIds, id));
    const errors = listen(Events.IMAGE_LOAD_ERROR);
    const callback = jest.fn();
    volumes.forEach((volume) => volume.load(callback));
    for (let i = 0; i < 4; i++) {
      await deliver();
    }

    expect(errors).toHaveLength(0);
    expect(volumes.map(status)).toEqual([LOADED, LOADED]);
    expect(volumes.map(voxels)).toEqual([
      [1, 2],
      [1, 2],
    ]);
    expect(callback).toHaveBeenCalledTimes(2);
  });

  it('loads although the reduced request of the other pane fails or its volume leaves', async () => {
    const imageIds = series('a', 2);
    useStages(LOSSY_THEN_FINAL, 'staged');
    const staged = makeVolume(imageIds, 'staged');
    const plain = makeVolume(imageIds, 'plain');
    const callback = jest.fn();
    staged.load();
    plain.load(callback);
    cache.removeVolumeLoadObject('staged');
    await fail([imageIds[0]]);
    await deliver();
    await deliver();

    expect(callback.mock.calls).toEqual([
      [expect.objectContaining({ success: true })],
    ]);
    expect(voxels(plain)).toEqual([1, 2]);
  });

  it('fails without an unhandled rejection when the request that waited fails', async () => {
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    const [imageId] = series('a', 1);
    useStages(LOSSY_THEN_FINAL, 'stack');
    const shown = openStack([imageId], 0);
    const volume = makeVolume([imageId], 'plain');
    const errors = listen(Events.IMAGE_LOAD_ERROR);
    volume.load();
    await deliver();
    await fail();
    process.off('unhandledRejection', unhandled);

    expect(shown).toEqual([LOSSY, 'HTTP 500']);
    expect(errors.map(({ error }) => error.message)).toEqual(['HTTP 500']);
    expect(status(volume)).toEqual(INCOMPLETE);
    // The reduced picture stays, and no request is left behind.
    expect(voxels(volume)).toEqual([1 + REDUCED]);
    expect(cache.getImageLoadObject(imageId)).toBeFalsy();
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('asks for nothing better once the volume that waited is cancelled', async () => {
    const imageIds = series('a', 2);
    useStages([{ id: 'lossy', retrieveType: 'lossy' }], 'staged');
    makeVolume(imageIds, 'staged').load();
    const plain = makeVolume(imageIds, 'plain');
    plain.load();
    plain.cancelLoading();
    await deliver();

    expect(requested()).toEqual(['0 reduced', '1 reduced']);
  });

  it('asks for nothing better once a stage that waited is cancelled', async () => {
    const imageIds = series('a', 2);
    useStages([{ id: 'sub', retrieveType: 'sub' }], 'first');
    useStages([{ id: 'final', retrieveType: 'final' }], 'second');
    makeVolume(imageIds, 'first').load();
    const second = makeVolume(imageIds, 'second');
    second.load();
    second.cancelLoading();
    await deliver();

    expect(requested()).toEqual(['0 reduced', '1 reduced']);
  });

  it('leaves the final request of another pane alone when a stage ends', async () => {
    const [imageId] = series('a', 1);
    useStages(LOSSY_THEN_FINAL, 'staged');
    const staged = makeVolume([imageId], 'staged');
    staged.load();
    // A stack asks for the final image, which waits for the lossy one.
    const stack = imageLoader.loadAndCacheImage(imageId);
    await deliver();
    expect(waiting(imageId)).toHaveLength(1);
    expect(requested()).toEqual(['0 reduced', '0']);
    await deliver();

    expect((await stack).imageQualityStatus).toBe(FULL_RESOLUTION);
    expect(status(staged)).toEqual(LOADED);
    expect(cache.getCacheSize()).toBe(BYTES);
  });

  it('waits for the last byte range, and not for the first one of another pane', async () => {
    const imageIds = series('a', 2);
    imageRetrieveMetadataProvider.add('staged', {
      stages: [
        { id: 'first', retrieveType: 'first' },
        { id: 'last', retrieveType: 'last' },
      ],
      retrieveOptions: { first: { rangeIndex: 0 }, last: { rangeIndex: -1 } },
    });
    const staged = makeVolume(imageIds, 'staged');
    const plain = makeVolume(imageIds, 'plain');
    staged.load();
    plain.load();
    await deliver();
    expect(status(plain)).toEqual(LOADING);
    await deliver();

    expect([staged, plain].map(status)).toEqual([LOADED, LOADED]);
    expect(requests).toHaveLength(4);
  });

  it('does not fetch a reduced image again that is all a request asked for', async () => {
    const [imageId] = series('a', 1);
    const lossy = { retrieveOptions: { imageQualityStatus: LOSSY } };
    const first = imageLoader.loadAndCacheImage(imageId, lossy);
    await deliver();
    const image = await first;

    expect(await imageLoader.loadAndCacheImage(imageId, lossy)).toBe(image);
    expect(requests).toHaveLength(1);
    const final = imageLoader.loadImage(imageId);
    await deliver();
    expect((await final).imageQualityStatus).toBe(FULL_RESOLUTION);
    expect(requested()).toEqual(['0 reduced', '0']);
  });
});

// The code of the page itself, from the creation of the volume on. It has to
// find the end of a load that ends inside load(), and of none that failed.
describe('the page about streaming', () => {
  const page = readFileSync(
    resolve(
      __dirname,
      '../../docs/docs/concepts/streaming-image-volume/streaming.md'
    ),
    'utf8'
  );
  const [create, listener, callback, ...others] = [
    ...page.matchAll(/```js\n([\s\S]*?)```/g),
  ].map(([, code]) => code.replace(/^import .*/m, ''));
  const ID = 'cornerstoneStreamingImageVolume:CT_VOLUME';

  /** Runs an example of the page, and gives the voxels of each histogram. */
  async function run(example, ctImageIds) {
    volumeLoader.registerVolumeLoader(
      'cornerstoneStreamingImageVolume',
      cornerstoneStreamingImageVolumeLoader
    );
    const histograms = [];
    const names = {
      Enums: { Events },
      eventTarget,
      volumeLoader,
      ctImageIds,
      computeHistogram: (volume) => histograms.push(voxels(volume)),
    };
    const code = `return (async () => {${create}\n${example}})()`;
    await new Function(...Object.keys(names), code)(...Object.values(names));
    await settle();
    return histograms;
  }

  it('has an example with a listener and one with a callback', () => {
    expect(listener).toContain('addEventListener');
    expect(callback).toContain('ctVolume.load(() =>');
    expect(others).toEqual([]);
  });

  it.each([
    ['listener', listener],
    ['callback', callback],
  ])('reads the voxels once, with the %s', async (_, example) => {
    const imageIds = series('a', 3);
    const added = jest.spyOn(eventTarget, 'addEventListener');
    const removed = jest.spyOn(eventTarget, 'removeEventListener');
    const ends = (spy) =>
      spy.mock.calls.filter(
        ([name]) => name === Events.IMAGE_VOLUME_LOADING_COMPLETED
      ).length;

    const streamed = await run(example, imageIds);
    expect(streamed).toEqual([]);
    await deliver();
    expect(streamed).toEqual([[1, 2, 3]]);

    // The same volume again: it is complete, and no event comes.
    expect(await run(example, imageIds)).toEqual([[1, 2, 3]]);

    // A new volume of cached images: its load ends inside load().
    cache.removeVolumeLoadObject(ID);
    expect(await run(example, imageIds)).toEqual([[1, 2, 3]]);
    expect(requests).toHaveLength(3);
    expect(streamed).toHaveLength(1);
    expect(ends(removed)).toBe(ends(added));
  });

  it.each([
    ['one image', 1],
    ['every image', 3],
  ])('reads no voxels after %s failed', async (_, count) => {
    const imageIds = series('a', 3);
    const heard = await run(listener, imageIds);
    const called = await run(callback, imageIds);
    await fail(imageIds.slice(0, count));
    await deliver();
    expect([heard, called]).toEqual([[], []]);

    // A viewport mounts the volume, which asks again.
    cache.getVolume(ID).load();
    await deliver();
    expect(heard).toEqual([[1, 2, 3]]);
    expect(called).toEqual([]);
  });
});
