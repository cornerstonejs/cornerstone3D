import {
  describe,
  it,
  expect,
  jest,
  beforeEach,
  afterEach,
} from '@jest/globals';
import {
  cache,
  Enums,
  imageLoadPoolManager,
  RenderingEngine,
  setUseCPURendering,
  triggerEvent,
} from '@cornerstonejs/core';
import stackPrefetch from '../../../src/utilities/stackPrefetch/stackPrefetch';
import stackContextPrefetch from '../../../src/utilities/stackPrefetch/stackContextPrefetch';

const { STACK_NEW_IMAGE } = Enums.Events;
const makeStack = (name) =>
  Array.from({ length: 20 }, (_, k) => `image:${name}:${k}`);

let engine;
let addRequest;
let numViewports = 0;

// A real viewport, only the stack it reports is stubbed.
function createViewport(imageIds) {
  const element = document.createElement('div');
  const viewportId = `prefetch-multi-${numViewports++}`;
  engine.enableElement({
    viewportId,
    type: Enums.ViewportType.STACK,
    element,
  });
  const viewport = engine.getViewport(viewportId);
  jest.spyOn(viewport, 'getImageIds').mockReturnValue(imageIds);
  const getCurrentImageIdIndex = jest
    .spyOn(viewport, 'getCurrentImageIdIndex')
    .mockReturnValue(0);

  return { element, getCurrentImageIdIndex };
}

// Shows a new image in the viewport, as StackViewport does after a scroll.
function showImage(viewport, imageIdIndex) {
  viewport.getCurrentImageIdIndex.mockReturnValue(imageIdIndex);
  triggerEvent(viewport.element, STACK_NEW_IMAGE, { imageIdIndex });
}

const requestedImageIds = () =>
  addRequest.mock.calls.map(([, , details]) => details.imageId);
const requestedFrom = (name) =>
  requestedImageIds().filter((imageId) => imageId.startsWith(`image:${name}:`));

beforeEach(() => {
  setUseCPURendering(true);
  // jsdom has no canvas
  jest
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(
      new Proxy({}, { get: () => () => ({ data: new Uint8ClampedArray(4) }) })
    );
  engine = new RenderingEngine('prefetch-multi-engine');
  addRequest = jest
    .spyOn(imageLoadPoolManager, 'addRequest')
    .mockImplementation(() => undefined);
  jest.useFakeTimers();
});

afterEach(() => {
  engine.destroy();
  cache.purgeCache();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe.each([
  ['stackPrefetch', stackPrefetch],
  ['stackContextPrefetch', stackContextPrefetch],
])('%s with several viewports', (_, prefetch) => {
  it('prefetches for each viewport that shows a new image at the same time', () => {
    const first = createViewport(makeStack('a'));
    const second = createViewport(makeStack('b'));
    prefetch.enable(first.element);
    prefetch.enable(second.element);
    addRequest.mockClear();

    showImage(first, 10);
    showImage(second, 10);
    jest.advanceTimersByTime(20);

    expect(requestedFrom('a')).toContain('image:a:11');
    expect(requestedFrom('b')).toContain('image:b:11');
    prefetch.disable(first.element);
    prefetch.disable(second.element);
  });

  it('keeps the pending prefetch of a viewport when another one is disabled', () => {
    const first = createViewport(makeStack('a'));
    const second = createViewport(makeStack('b'));
    prefetch.enable(first.element);
    prefetch.enable(second.element);
    addRequest.mockClear();

    showImage(first, 10);
    prefetch.disable(second.element);
    jest.advanceTimersByTime(20);

    expect(requestedFrom('a')).toContain('image:a:11');
    prefetch.disable(first.element);
  });

  it('still prefetches once for several quick new images in one viewport', () => {
    const first = createViewport(makeStack('a'));
    prefetch.enable(first.element);
    addRequest.mockClear();

    showImage(first, 8);
    showImage(first, 9);
    showImage(first, 10);
    jest.advanceTimersByTime(20);

    const requested = requestedImageIds();
    expect(requested).toContain('image:a:11');
    // One prefetch run queues each image once.
    expect(new Set(requested).size).toBe(requested.length);
    prefetch.disable(first.element);
  });

  it('does not prefetch after disable', () => {
    const first = createViewport(makeStack('a'));
    prefetch.enable(first.element);
    addRequest.mockClear();

    showImage(first, 10);
    prefetch.disable(first.element);
    jest.advanceTimersByTime(20);

    expect(requestedImageIds()).toEqual([]);
  });
});
