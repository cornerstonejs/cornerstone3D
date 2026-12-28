import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import {
  cache,
  displaySetRegistry,
  Enums,
  eventTarget,
  imageLoader,
  imageLoadPoolManager,
  init,
  metaData,
  setRenderBackend,
  triggerEvent,
  utilities,
} from '@cornerstonejs/core';
import { createPlanarViewportOnStandInEngine } from '../../../../core/test/utils/planarViewportOnStandInEngine';
import stackContextPrefetch from '../../../src/utilities/stackPrefetch/stackContextPrefetch';
import { getToolState } from '../../../src/utilities/stackPrefetch/state';

const { IMAGE_CACHE_IMAGE_REMOVED, NEW_IMAGE } = Enums.Events;
const STACK_SIZE = 20;
const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const sliceOf = (imageId) => Number(imageId.split(':').pop());
const makeStack = (name) =>
  Array.from({ length: STACK_SIZE }, (_, k) => `held:${name}:${k}`);

/** The loads that the loader was asked for and that have not ended. */
let held;
/** Every image id that the loader was asked for. */
let requested;

function holdImage(imageId) {
  requested.push(imageId);

  const pixels = new Uint8Array(16).fill(sliceOf(imageId));
  const image = {
    imageId,
    rows: 4,
    columns: 4,
    width: 4,
    height: 4,
    slope: 1,
    intercept: 0,
    windowCenter: 40,
    windowWidth: 80,
    minPixelValue: 0,
    maxPixelValue: 20,
    numberOfComponents: 1,
    dataType: 'Uint8Array',
    rowPixelSpacing: 1,
    columnPixelSpacing: 1,
    sizeInBytes: 16,
    imageFrame: { photometricInterpretation: 'MONOCHROME2' },
    getPixelData: () => pixels,
    voxelManager: utilities.VoxelManager.createImageVoxelManager({
      width: 4,
      height: 4,
      numberOfComponents: 1,
      scalarData: pixels,
    }),
  };

  return {
    promise: new Promise((resolve) => held.push(() => resolve(image))),
  };
}

/** Lets the running loads end, and those that they start, for some rounds. */
async function finishLoads(rounds = 20) {
  for (let round = 0; round < rounds; round++) {
    held.splice(0).forEach((finish) => finish());
    await wait(6);
  }
}

const provider = (type, imageId) =>
  String(imageId).startsWith('held:')
    ? {
        imagePlaneModule: {
          frameOfReferenceUID: 'held-frame',
          rows: 4,
          columns: 4,
          imageOrientationPatient: [1, 0, 0, 0, 1, 0],
          rowCosines: [1, 0, 0],
          columnCosines: [0, 1, 0],
          imagePositionPatient: [0, 0, sliceOf(imageId)],
          pixelSpacing: [1, 1],
          rowPixelSpacing: 1,
          columnPixelSpacing: 1,
        },
        imagePixelModule: {
          photometricInterpretation: 'MONOCHROME2',
          samplesPerPixel: 1,
          bitsAllocated: 8,
          bitsStored: 8,
          pixelRepresentation: 0,
        },
        generalSeriesModule: { modality: 'MR', seriesInstanceUID: 'held' },
      }[type]
    : undefined;

describe('stackContextPrefetch.disable while requests run', () => {
  const engines = [];

  beforeAll(() => {
    window.devicePixelRatio = 1;
    init({});
  });

  beforeEach(() => {
    held = [];
    requested = [];
    setRenderBackend('cpu');
    imageLoader.registerImageLoader('held', holdImage);
    metaData.addProvider(provider, 20000);
  });

  afterEach(async () => {
    engines.forEach(({ element, renderingEngine }) => {
      stackContextPrefetch.disable(element);
      renderingEngine.destroy();
      element.remove();
    });
    engines.length = 0;
    await finishLoads(2);
    setRenderBackend('auto');
    cache.purgeCache();
    displaySetRegistry.clear();
    metaData.removeProvider(provider);
    imageLoader.unregisterAllImageLoaders();
  });

  /** A planar viewport that shows the image `index` of a stack. */
  async function show(viewportId, imageIds, index) {
    const element = document.createElement('div');

    document.body.appendChild(element);
    for (const name of ['offset', 'client']) {
      Object.defineProperty(element, `${name}Width`, { value: 64 });
      Object.defineProperty(element, `${name}Height`, { value: 64 });
    }

    const { renderingEngine, viewport } = createPlanarViewportOnStandInEngine(
      element,
      viewportId
    );

    renderingEngine.getViewport = (id) =>
      id === viewportId ? viewport : undefined;
    element.dataset.viewportUid = viewportId;
    element.dataset.renderingEngineUid = renderingEngine.id;
    engines.push({ element, renderingEngine });

    displaySetRegistry.add(viewportId, { imageIds });
    const mounted = viewport.setDisplaySets({
      displaySetId: viewportId,
      options: { initialImageIdIndex: index },
    });

    while (!held.length && !cache.isLoaded(imageIds[index])) {
      await wait();
    }
    held.splice(0).forEach((finish) => finish());
    await mounted;
    requested = [];

    return { element, viewport };
  }

  const loadedOf = (imageIds) =>
    imageIds.filter((imageId) => cache.isLoaded(imageId)).length;

  it('fills the cache with the stack while it is enabled', async () => {
    const imageIds = makeStack('enabled');
    const { element } = await show('enabled', imageIds, 5);

    stackContextPrefetch.enable(element);
    await finishLoads();

    expect(loadedOf(imageIds)).toBe(STACK_SIZE);
  });

  it('starts no load after disable, when the running ones end', async () => {
    const imageIds = makeStack('disabled');
    const { element } = await show('disabled', imageIds, 5);

    stackContextPrefetch.enable(element);
    expect(held).toHaveLength(4);
    stackContextPrefetch.disable(element);
    await finishLoads();

    expect(requested.map(sliceOf).sort()).toEqual([3, 4, 6, 7]);
    expect(loadedOf(imageIds)).toBe(5);
    expect(getToolState(element)).toBeUndefined();
  });

  it('starts no load after the viewport goes, when the running ones end', async () => {
    const imageIds = makeStack('gone');
    const { element } = await show('gone', imageIds, 5);

    stackContextPrefetch.enable(element);
    stackContextPrefetch.disable(element);
    engines.pop().renderingEngine.destroy();
    await finishLoads();

    expect(requested).toHaveLength(4);
  });

  it('fills the cache when it is enabled again before the running loads end', async () => {
    const imageIds = makeStack('again');
    const { element } = await show('again', imageIds, 5);

    stackContextPrefetch.enable(element);
    stackContextPrefetch.disable(element);
    stackContextPrefetch.enable(element);
    await finishLoads();

    expect(loadedOf(imageIds)).toBe(STACK_SIZE);
  });

  it('goes on in a second viewport when the first one is disabled', async () => {
    const first = makeStack('first');
    const second = makeStack('second');
    const one = await show('first', first, 5);
    const two = await show('second', second, 5);

    stackContextPrefetch.enable(one.element);
    stackContextPrefetch.enable(two.element);
    stackContextPrefetch.disable(one.element);
    await finishLoads();

    // The image on display, and the four whose requests ran.
    expect(loadedOf(first)).toBe(5);
    expect(loadedOf(second)).toBe(STACK_SIZE);
  });

  it('goes on in a second viewport of the same stack when the first one is disabled', async () => {
    const imageIds = makeStack('shared');
    const one = await show('one', imageIds, 5);
    const two = await show('two', imageIds, 12);

    stackContextPrefetch.enable(one.element);
    stackContextPrefetch.enable(two.element);
    stackContextPrefetch.disable(one.element);

    const queuedFor = new Set();
    const { addRequest } = imageLoadPoolManager;

    imageLoadPoolManager.addRequest = function (fn, type, details, ...rest) {
      queuedFor.add(details.element);
      return addRequest.call(this, fn, type, details, ...rest);
    };

    try {
      await finishLoads();
    } finally {
      delete imageLoadPoolManager.addRequest;
    }

    expect([...queuedFor]).toEqual([two.element]);
    expect(loadedOf(imageIds)).toBe(STACK_SIZE);
  });

  it.each([
    ['first', 1, 0],
    ['last', STACK_SIZE - 2, STACK_SIZE - 1],
  ])(
    'fills the cache after a scroll to the %s image while requests run',
    async (name, from, to) => {
      const imageIds = makeStack(name);
      const { element, viewport } = await show(name, imageIds, from);

      stackContextPrefetch.enable(element);
      const shown = viewport.setImageIdIndex(to);
      triggerEvent(element, NEW_IMAGE);
      await wait(20);
      await finishLoads();
      await shown;

      expect(loadedOf(imageIds)).toBe(STACK_SIZE);
    }
  );

  it('keeps one cache listener after three calls of enable, and none after disable', async () => {
    const count = () =>
      eventTarget.listeners[IMAGE_CACHE_IMAGE_REMOVED]?.length ?? 0;
    const before = count();
    const { element } = await show('listeners', makeStack('listeners'), 5);

    stackContextPrefetch.enable(element);
    stackContextPrefetch.enable(element);
    stackContextPrefetch.enable(element);
    expect(count()).toBe(before + 1);

    stackContextPrefetch.disable(element);
    expect(count()).toBe(before);
  });
});
