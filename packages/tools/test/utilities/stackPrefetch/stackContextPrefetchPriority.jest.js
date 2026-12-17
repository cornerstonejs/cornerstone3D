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
  const viewportId = `prefetch-priority-${numViewports++}`;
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

// Shows a new image in the viewport, as StackViewport does after a scroll,
// and waits for the delayed prefetch.
function showImage(viewport, imageIdIndex) {
  viewport.getCurrentImageIdIndex.mockReturnValue(imageIdIndex);
  triggerEvent(viewport.element, STACK_NEW_IMAGE, { imageIdIndex });
  jest.advanceTimersByTime(20);
}

// The priority of each queued prefetch request of one stack.
const prioritiesOf = (name) =>
  addRequest.mock.calls
    .filter(([, , details]) => details.imageId.startsWith(`image:${name}:`))
    .map(([, , , priority]) => priority);

beforeEach(() => {
  setUseCPURendering(true);
  // jsdom has no canvas
  jest
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(
      new Proxy({}, { get: () => () => ({ data: new Uint8ClampedArray(4) }) })
    );
  engine = new RenderingEngine('prefetch-priority-engine');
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

describe('stackContextPrefetch priority with several viewports', () => {
  it('uses the priority of each viewport when it shows a new image', () => {
    const first = createViewport(makeStack('a'));
    const second = createViewport(makeStack('b'));
    stackContextPrefetch.enable(first.element, -5);
    stackContextPrefetch.enable(second.element, 5);
    addRequest.mockClear();

    showImage(first, 10);
    showImage(second, 10);

    const firstPriorities = prioritiesOf('a');
    const secondPriorities = prioritiesOf('b');
    expect(firstPriorities.length).toBeGreaterThan(0);
    expect(secondPriorities.length).toBeGreaterThan(0);
    expect(new Set(firstPriorities)).toEqual(new Set([-5]));
    expect(new Set(secondPriorities)).toEqual(new Set([5]));
    stackContextPrefetch.disable(first.element);
    stackContextPrefetch.disable(second.element);
  });

  it('keeps the priority of a viewport when another one is enabled again', () => {
    const first = createViewport(makeStack('a'));
    const second = createViewport(makeStack('b'));
    stackContextPrefetch.enable(first.element, 0);
    stackContextPrefetch.enable(second.element, 0);
    stackContextPrefetch.disable(second.element);
    stackContextPrefetch.enable(second.element, 10);
    addRequest.mockClear();

    showImage(first, 10);

    const firstPriorities = prioritiesOf('a');
    expect(firstPriorities.length).toBeGreaterThan(0);
    expect(new Set(firstPriorities)).toEqual(new Set([0]));
    stackContextPrefetch.disable(first.element);
    stackContextPrefetch.disable(second.element);
  });

  it('uses the enable priority for the first prefetch of each viewport', () => {
    const first = createViewport(makeStack('a'));
    const second = createViewport(makeStack('b'));
    stackContextPrefetch.enable(first.element, -5);
    stackContextPrefetch.enable(second.element, 5);

    expect(new Set(prioritiesOf('a'))).toEqual(new Set([-5]));
    expect(new Set(prioritiesOf('b'))).toEqual(new Set([5]));
    stackContextPrefetch.disable(first.element);
    stackContextPrefetch.disable(second.element);
  });

  it('uses the default priority 0 for a single viewport', () => {
    const first = createViewport(makeStack('a'));
    stackContextPrefetch.enable(first.element);
    addRequest.mockClear();

    showImage(first, 10);

    const firstPriorities = prioritiesOf('a');
    expect(firstPriorities.length).toBeGreaterThan(0);
    expect(new Set(firstPriorities)).toEqual(new Set([0]));
    stackContextPrefetch.disable(first.element);
  });

  it('uses the new priority after the same viewport is enabled again', () => {
    const first = createViewport(makeStack('a'));
    stackContextPrefetch.enable(first.element, 3);
    stackContextPrefetch.disable(first.element);
    stackContextPrefetch.enable(first.element, -2);
    addRequest.mockClear();

    showImage(first, 10);

    const firstPriorities = prioritiesOf('a');
    expect(firstPriorities.length).toBeGreaterThan(0);
    expect(new Set(firstPriorities)).toEqual(new Set([-2]));
    stackContextPrefetch.disable(first.element);
  });
});
