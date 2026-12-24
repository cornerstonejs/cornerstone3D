import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  getRenderingCapabilities,
  getRenderingEngines,
  imageLoader,
  init,
  RenderingEngine,
  resetRenderingCapabilities,
  type PlanarViewport,
} from '@cornerstonejs/core';
import {
  greyAt,
  registerHeldImageStack,
  type HeldImageStack,
} from './harness/heldImageStack';

// #978: an image that is larger than the largest 2D texture of the device.
// WebGL refuses its texture, and the pane stayed empty.

const { RenderBackends, ViewportType } = Enums;
const LIMIT = 2048;
const LARGE = 2100;

let stacks: Record<'small' | 'large' | 'colour', HeldImageStack>;
let refused = 0;
/** An image that was too large once is known by its id in a later test. */
let round = 0;

/** A device with a 2D texture limit of `LIMIT`, before its first context. */
function limitTextures() {
  const { prototype } = WebGL2RenderingContext;
  const { getParameter, texImage2D, texStorage2D } = prototype;
  const isRefused = (width: unknown, height: unknown) => {
    const over = Math.max(Number(width) || 0, Number(height) || 0) > LIMIT;

    refused += Number(over);

    return over;
  };

  vi.spyOn(prototype, 'getParameter').mockImplementation(function (name) {
    return name === this.MAX_TEXTURE_SIZE
      ? LIMIT
      : getParameter.call(this, name);
  });
  vi.spyOn(prototype, 'texImage2D').mockImplementation(function (...args) {
    if (args.length < 9 || !isRefused(args[3], args[4])) {
      texImage2D.apply(this, args);
    }
  });
  vi.spyOn(prototype, 'texStorage2D').mockImplementation(function (...args) {
    if (!isRefused(args[3], args[4])) {
      texStorage2D.apply(this, args);
    }
  });
}

beforeEach(() => {
  refused = 0;
  round++;
  limitTextures();
  resetRenderingCapabilities({ clearStorage: true });
  init();
  expect(getRenderingCapabilities().maxTextureSize).toBe(LIMIT);
  stacks = {
    small: registerHeldImageStack({
      name: `small${round}`,
      sliceCount: 2,
      value: () => 60,
    }),
    large: registerHeldImageStack({
      name: `large${round}`,
      sliceCount: 1,
      size: LARGE,
      value: () => 180,
      // Between the two small images: a view finds its image by its place.
      position: () => 0.5,
    }),
    colour: registerHeldImageStack({
      name: `colour${round}`,
      sliceCount: 1,
      size: LARGE,
      colour: () => [200, 100, 50],
    }),
  };
  displaySetRegistry.add('small', { imageIds: stacks.small.imageIds });
  displaySetRegistry.add('large', { imageIds: stacks.large.imageIds });
  displaySetRegistry.add('colour', { imageIds: stacks.colour.imageIds });
  displaySetRegistry.add('mixed', {
    imageIds: [
      stacks.small.imageIds[0],
      stacks.large.imageIds[0],
      stacks.small.imageIds[1],
    ],
  });
});

afterEach(() => {
  getRenderingEngines().forEach((engine) => engine.destroy());
  vi.restoreAllMocks();
  resetRenderingCapabilities({ clearStorage: true });
  cache.purgeCache();
  Object.values(stacks).forEach((stack) => stack.unregister());
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  document.body.innerHTML = '';
});

function addPane(): PlanarViewport {
  const element = document.createElement('div');

  element.style.cssText = 'width:200px;height:200px';
  document.body.appendChild(element);

  const engine = new RenderingEngine('limit');

  engine.enableElement({
    viewportId: 'pane',
    type: ViewportType.PLANAR,
    element,
  });

  return engine.getViewport<PlanarViewport>('pane');
}

const planOf = (viewport: PlanarViewport) => {
  const [{ draw, backend, reason }] = viewport.getRenderPlan();

  return { draw, backend, reason };
};
const CANVAS = { draw: 'canvas', backend: 'cpu', reason: 'textureSize' };
const WEBGL = { draw: 'webgl', backend: 'gpu', reason: undefined };

test.each([
  ['grey', 'large', RenderBackends.Auto, 180],
  ['colour', 'colour', RenderBackends.Auto, 200],
  ['grey, with the GPU backend pinned', 'large', RenderBackends.GPU, 180],
])(
  'draws a too large %s image on the canvas',
  async (_name, displaySetId, renderBackend, value) => {
    const pane = addPane();

    await pane.setDisplaySets({ displaySetId, options: { renderBackend } });
    await expect
      .poll(() => Math.abs(greyAt(pane) - value))
      .toBeLessThanOrEqual(1);

    expect(planOf(pane)).toEqual(CANVAS);
    expect(refused).toBe(0);
  }
);

test('keeps WebGL for images within the limit', async () => {
  const pane = addPane();

  await pane.setDisplaySets({ displaySetId: 'small' });
  await expect.poll(() => greyAt(pane)).toBe(60);

  expect(planOf(pane)).toEqual(WEBGL);
});

test('goes back to WebGL when the image id names a smaller image later', async () => {
  const pane = addPane();

  await pane.setDisplaySets({ displaySetId: 'large' });
  await expect.poll(() => greyAt(pane)).toBe(180);
  expect(planOf(pane)).toEqual(CANVAS);

  pane.removeDisplaySet('large');
  stacks.large.unregister();
  cache.purgeCache();
  stacks.large = registerHeldImageStack({
    name: `large${round}`,
    sliceCount: 1,
    value: () => 90,
  });

  await pane.setDisplaySets({ displaySetId: 'large' });
  await expect.poll(() => greyAt(pane)).toBe(90);
  expect(planOf(pane)).toEqual(WEBGL);
});

test('moves a stack to the canvas at the scroll to its first too large image, and shows each image', async () => {
  const pane = addPane();

  await pane.setDisplaySets({ displaySetId: 'mixed' });
  await expect.poll(() => greyAt(pane)).toBe(60);
  expect(planOf(pane)).toEqual(WEBGL);

  await pane.setImageIdIndex(1);
  await expect.poll(() => greyAt(pane)).toBe(180);
  expect(planOf(pane)).toEqual(CANVAS);
  expect(pane.getCurrentImageIdIndex()).toBe(1);

  await pane.setImageIdIndex(2);
  await expect.poll(() => greyAt(pane)).toBe(60);
  expect(pane.getCurrentImageIdIndex()).toBe(2);
  expect(planOf(pane)).toEqual(CANVAS);
  expect(refused).toBe(0);
});
