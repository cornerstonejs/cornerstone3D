import { describe, it, expect, jest, afterEach } from '@jest/globals';
import {
  cache,
  Enums,
  imageLoader,
  ProgressiveRetrieveImages,
  utilities,
} from '@cornerstonejs/core';

const mockImageIds = Array.from({ length: 3 }, (_, k) => `ranges:${k}`);

jest.mock('../../../src/utilities/stackPrefetch/stackPrefetchUtils', () => ({
  ...jest.requireActual(
    '../../../src/utilities/stackPrefetch/stackPrefetchUtils'
  ),
  getStackData: () => ({ currentImageIdIndex: 0, imageIds: mockImageIds }),
}));
// The state of the prefetch, kept for an element with no rendering engine.
jest.mock('../../../src/utilities/stackPrefetch/state', () => {
  const mockState = new Map();
  return {
    addToolState: (element, data) => mockState.set(element, data),
    getToolState: (element) => mockState.get(element),
    removeToolState: (element) => mockState.delete(element),
  };
});

import stackPrefetch from '../../../src/utilities/stackPrefetch/stackPrefetch';
import stackContextPrefetch from '../../../src/utilities/stackPrefetch/stackContextPrefetch';

const { ImageQualityStatus } = Enums;
const { imageRetrieveMetadataProvider } = utilities;
const [, nextImageId] = mockImageIds;

/** The options of each request that reached the loader, by image. */
const requests = [];
/** The requests that wait for the server, when it is held. */
let held;

function makeImage(imageId, imageQualityStatus) {
  const scalarData = new Uint8Array(4);
  const voxelManager = utilities.VoxelManager.createImageVoxelManager({
    width: 2,
    height: 2,
    numberOfComponents: 1,
    scalarData,
  });

  return {
    imageId,
    imageQualityStatus,
    width: 2,
    height: 2,
    rows: 2,
    columns: 2,
    numberOfComponents: 1,
    dataType: 'Uint8Array',
    sizeInBytes: 4,
    voxelManager,
    getPixelData: () => voxelManager.getScalarData(),
  };
}

// As the DICOM image loader does, a range before the last one gives a reduced
// image.
imageLoader.registerImageLoader('ranges', (imageId, { retrieveOptions }) => {
  requests.push({ imageId, retrieveOptions });
  const { rangeIndex = -1 } = retrieveOptions ?? {};
  const image = makeImage(
    imageId,
    rangeIndex === -1
      ? ImageQualityStatus.FULL_RESOLUTION
      : ImageQualityStatus.SUBRESOLUTION
  );

  return {
    promise: held
      ? new Promise((resolve) => held.push(() => resolve(image)))
      : Promise.resolve(image),
  };
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
const requestsOf = (imageId) =>
  requests
    .filter((request) => request.imageId === imageId)
    .map(({ retrieveOptions }) => retrieveOptions);

/** Shows an image with the stages of the configuration, as a viewport does. */
function scrollTo(imageId, configuration) {
  return ProgressiveRetrieveImages.createProgressive({
    stages: ProgressiveRetrieveImages.sequentialRetrieveStages.stages,
    ...configuration,
  }).loadImages([imageId], {
    successCallback: () => undefined,
    errorCallback: () => undefined,
    getLoaderImageOptions: () => ({}),
  });
}

const singleFast = { rangeIndex: 0, decodeLevel: 3 };
const singleFinal = { rangeIndex: -1 };

describe.each([
  ['stackPrefetch', stackPrefetch],
  ['stackContextPrefetch', stackContextPrefetch],
])('%s with a staged retrieve configuration', (_, prefetcher) => {
  const element = document.createElement('div');

  function enable(configuration) {
    imageRetrieveMetadataProvider.add('stack', configuration);
    prefetcher.enable(element);
    return settle();
  }

  afterEach(async () => {
    prefetcher.disable(element);
    held = undefined;
    imageRetrieveMetadataProvider.clear();
    await settle();
    cache.purgeCache();
    requests.length = 0;
  });

  it('asks for the whole image, which a scroll then takes from the cache', async () => {
    const configuration = { retrieveOptions: { singleFast, singleFinal } };

    await enable(configuration);
    expect(requestsOf(nextImageId)).toEqual([singleFinal]);

    await scrollTo(nextImageId, configuration);
    expect(requestsOf(nextImageId)).toEqual([singleFinal]);
    expect(cache.getImageQuality(nextImageId)).toBe(
      ImageQualityStatus.FULL_RESOLUTION
    );
  });

  it('shares its request with a scroll that comes before the image', async () => {
    const configuration = { retrieveOptions: { singleFast, singleFinal } };
    held = [];

    await enable(configuration);
    const shown = scrollTo(nextImageId, configuration);
    await settle();
    held.forEach((answer) => answer());
    await shown;

    expect(requestsOf(nextImageId)).toEqual([singleFinal]);
  });

  it('uses the default entry of the configuration', async () => {
    const byDefault = { streaming: true };

    await enable({
      retrieveOptions: { singleFast, singleFinal, default: byDefault },
    });

    expect(requestsOf(nextImageId)).toEqual([byDefault]);
  });

  it('asks for the image as it is stored when every entry is reduced', async () => {
    await enable({ retrieveOptions: { singleFast } });

    expect(requestsOf(nextImageId)).toEqual([{}]);
    expect(cache.getImageQuality(nextImageId)).toBe(
      ImageQualityStatus.FULL_RESOLUTION
    );
  });
});
