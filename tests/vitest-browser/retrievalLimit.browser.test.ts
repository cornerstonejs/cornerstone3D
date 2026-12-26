import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  imageLoader,
  imageRetrievalPoolManager,
  init as initCore,
  RenderingEngine,
  type PlanarViewport,
} from '@cornerstonejs/core';
import { destroy, init as initTools, utilities } from '@cornerstonejs/tools';
import { greyAt } from './harness/heldImageStack';
import {
  registerWadoRsSeries,
  settle,
  type WadoRsSeries,
} from './harness/wadoRsSeries';

// The limit of the retrieval pool with the real WADO-RS loader, whose requests
// are real ones: they wait until the test answers them.

const { RequestType, ViewportType } = Enums;
const SLICES = 12;
const value = (slice: number) => 60 + slice * 14;
const everySlice = Array.from({ length: SLICES }, (_, slice) => slice);
const limits = { ...imageRetrievalPoolManager.maxNumRequests };

let series: WadoRsSeries;
let engine: RenderingEngine | undefined;
let element: HTMLDivElement | undefined;

/** The slices whose downloads started, in order. */
const sent = () => series.sent.map(({ slice }) => slice);
const limitTo = (limit: number) =>
  imageRetrievalPoolManager.setMaxSimultaneousRequests(
    RequestType.Prefetch,
    limit
  );

beforeEach(() => {
  initCore();
  initTools();
  series = registerWadoRsSeries({ name: 'limit', slices: SLICES, value });
  displaySetRegistry.add('stack', { imageIds: series.imageIds });
});

afterEach(async () => {
  engine?.destroy();
  engine = undefined;
  Object.assign(imageRetrievalPoolManager.maxNumRequests, limits);
  await series.unregister();
  cache.purgeCache();
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  element?.remove();
  element = undefined;
  destroy();
});

test('the slice that the user jumps to passes the background load', async () => {
  limitTo(2);
  engine = new RenderingEngine('limit-engine');
  element = document.createElement('div');
  element.style.width = element.style.height = '256px';
  document.body.appendChild(element);
  engine.enableElement({
    viewportId: 'stack',
    type: ViewportType.PLANAR,
    element,
  });
  const viewport = engine.getViewport<PlanarViewport>('stack');
  const mounted = viewport.setDisplaySets({
    displaySetId: 'stack',
    options: { renderBackend: 'cpu' },
  });

  await settle();
  await series.answer();
  await mounted;
  utilities.stackPrefetch.enable(element);
  await settle();
  // All of them were sent at once, whatever the limit.
  expect(sent()).toEqual([0, 1, 2]);

  const jumped = viewport.setImageIdIndex(9);
  await settle();
  expect(sent()).toEqual([0, 1, 2, 9]);

  await series.answer(({ slice }) => slice === 9);
  await jumped;
  await expect
    .poll(() => Math.abs(greyAt(viewport) - value(9)))
    .toBeLessThan(7);
  // The background load did not have to end for it, and goes on.
  expect(cache.isLoaded(series.imageIds[1])).toBe(false);

  await series.finish();
  expect(sent().sort((a, b) => a - b)).toEqual(everySlice);
  expect(everySlice.filter((k) => !cache.isLoaded(series.imageIds[k]))).toEqual(
    []
  );
});

test('a download that fails lets the next one start', async () => {
  limitTo(1);
  const loads = series.imageIds.map((imageId) =>
    imageLoader
      .loadAndCacheImage(imageId, {
        requestType: RequestType.Prefetch,
      } as never)
      .then(
        () => 'loaded',
        () => 'failed'
      )
  );

  await settle();
  expect(sent()).toEqual([0]);
  await series.answer(undefined, 'error');
  expect(sent()).toEqual([0, 1]);
  await series.answer(undefined, 'error');
  expect(sent()).toEqual([0, 1, 2]);

  await series.finish();
  expect(sent()).toEqual(everySlice);
  expect(await Promise.all(loads)).toEqual([
    ...['failed', 'failed'],
    ...everySlice.slice(2).map(() => 'loaded'),
  ]);
});
