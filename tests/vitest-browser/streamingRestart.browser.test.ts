import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  eventTarget,
  imageLoadPoolManager,
  imageLoader,
  init as initCore,
  ProgressiveRetrieveImages,
  RenderingEngine,
  utilities,
  volumeLoader,
  type PlanarViewport,
  type StreamingImageVolume,
} from '@cornerstonejs/core';
import { utilities as toolsUtilities } from '@cornerstonejs/tools';
import { greyAt } from './harness/heldImageStack';
import {
  LOSSY_RENDITION,
  registerWadoRsSeries,
  settle,
  SLICE_SPACING,
  type WadoRsSeries,
} from './harness/wadoRsSeries';

// Loads that are cancelled, restarted, refused, ordered by the application, or
// shared by two panes, with the real WADO-RS loader and real panes. The test
// answers each frame request, and reads the greys that the panes show.

const { Events, OrientationAxis, RequestType, ViewportType } = Enums;
const { imageRetrieveMetadataProvider } = utilities;
const SIZE = 256;
const SLICES = 12;
const VOLUME_ID = 'cornerstoneStreamingImageVolume:streaming-restart';
const FRAME_BYTES = 32 * 32 * 2;
/** Slices differ by 14 greys, and a reduced image is far from all of them. */
const value = (slice: number) => 60 + slice * 14;
const LOSSY_GREY = 250;
const maxCacheSize = cache.getMaxCacheSize();
const maxNumRequests = { ...imageLoadPoolManager.maxNumRequests };

let series: WadoRsSeries;
let engine: RenderingEngine | undefined;
let elements: HTMLDivElement[] = [];

beforeEach(() => {
  initCore();
  series = registerWadoRsSeries({
    name: 'restart',
    slices: SLICES,
    value,
    lossyValue: () => LOSSY_GREY,
  });
  displaySetRegistry.add('stack', { imageIds: series.imageIds });
  displaySetRegistry.add('volume', {
    imageIds: series.imageIds,
    volumeId: VOLUME_ID,
  });
});

afterEach(async () => {
  engine?.destroy();
  engine = undefined;
  Object.assign(imageLoadPoolManager.maxNumRequests, maxNumRequests);
  cache.setMaxCacheSize(maxCacheSize);
  cache.purgeCache();
  await series.unregister();
  imageRetrieveMetadataProvider.clear();
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  elements.forEach((element) => element.remove());
  elements = [];
});

function createPane(viewportId: string) {
  engine ??= new RenderingEngine('streaming-restart-engine');

  const element = document.createElement('div');

  element.style.width = element.style.height = `${SIZE}px`;
  document.body.appendChild(element);
  elements.push(element);
  engine.enableElement({ viewportId, type: ViewportType.PLANAR, element });

  return engine.getViewport<PlanarViewport>(viewportId);
}

const getVolume = () => cache.getVolume(VOLUME_ID) as StreamingImageVolume;

/** The grey of each slice across a sagittal pane, by its place in the world. */
function greysAcross(viewport: PlanarViewport) {
  return Array.from({ length: SLICES }, (_, slice) => {
    const [x, y] = viewport.worldToCanvas([15, 15, slice * SLICE_SPACING]);

    return greyAt(viewport, x / SIZE, y / SIZE);
  });
}
const expected = Array.from({ length: SLICES }, (_, slice) => value(slice));
const isNear = (grey: number, wanted: number) => Math.abs(grey - wanted) <= 7;
const differing = (greys: number[], wanted = expected) =>
  greys.flatMap((grey, slice) =>
    isNear(grey, wanted[slice]) ? [] : [`${slice}: ${grey}`]
  );

/** The picture follows a delivery within the clock of the loading panes. */
const expectSlices = (viewport: PlanarViewport, wanted = expected) =>
  expect
    .poll(() => differing(greysAcross(viewport), wanted), { timeout: 4000 })
    .toEqual([]);

function useLossyFirst(key: string) {
  imageRetrieveMetadataProvider.add(key, {
    ...ProgressiveRetrieveImages.sequentialRetrieveStages,
    retrieveOptions: { singleFast: LOSSY_RENDITION, singleFinal: {} },
  });
}

function countEnds() {
  const ends = { count: 0 };
  const listener = (evt: Event) => {
    if ((evt as CustomEvent).detail.volumeId === VOLUME_ID) {
      ends.count++;
    }
  };

  eventTarget.addEventListener(Events.IMAGE_VOLUME_LOADING_COMPLETED, listener);

  return {
    ends,
    stop: () =>
      eventTarget.removeEventListener(
        Events.IMAGE_VOLUME_LOADING_COMPLETED,
        listener
      ),
  };
}

describe.each(['gpu', 'cpu'] as const)('on the %s', (renderBackend) => {
  const openVolume = async (viewport: PlanarViewport) => {
    await viewport.setDisplaySets({
      displaySetId: 'volume',
      options: { renderBackend, orientation: OrientationAxis.SAGITTAL },
    });
    viewport.setDisplaySetAppearance('volume', {
      voiRange: { lower: 0, upper: 255 },
    });
  };
  const openStack = async (viewport: PlanarViewport, slice: number) => {
    await viewport.setDisplaySets({
      displaySetId: 'stack',
      options: { renderBackend, initialImageIdIndex: slice },
    });
    viewport.setDisplaySetAppearance('stack', {
      voiRange: { lower: 0, upper: 255 },
    });
  };

  test.each(['before', 'after'])(
    'a stack opened %s the lossy images of a closed MPR pane arrive gets the full image',
    async (when) => {
      useLossyFirst(VOLUME_ID);
      const mpr = createPane('mpr');
      await openVolume(mpr);
      expect(series.waiting().every(({ lossy }) => lossy)).toBe(true);
      engine.disableElement('mpr');
      cache.removeVolumeLoadObject(VOLUME_ID);
      if (when === 'after') {
        await series.answer();
      }

      const stack = createPane('stack');
      const opened = openStack(stack, 4);
      await series.finish();
      await opened;

      await expect
        .poll(() => isNear(greyAt(stack), value(4)), { timeout: 4000 })
        .toBe(true);
      expect(cache.isLoaded(series.imageIds[4])).toBe(true);
      // Nobody asked for the other slices, which are not final.
      expect(cache.isLoaded(series.imageIds[7])).toBe(false);
    }
  );

  test('an MPR pane completes beside a stack that loads one of its images in stages', async () => {
    useLossyFirst('stack');
    const stack = createPane('stack');
    const opened = openStack(stack, 5);
    await settle();
    const mpr = createPane('mpr');
    await openVolume(mpr);
    const { ends, stop } = countEnds();
    await series.answer();
    // The volume shows the lossy slice meanwhile, and asks for the full one.
    expect(getVolume().loadStatus.loading).toBe(true);
    await expectSlices(
      mpr,
      expected.map((grey, slice) => (slice === 5 ? LOSSY_GREY : grey))
    );
    await series.finish();
    await opened;
    stop();

    await expectSlices(mpr);
    expect(getVolume().loadStatus).toMatchObject({
      loaded: true,
      loading: false,
    });
    expect(ends.count).toBe(1);
    expect(series.sent.filter(({ slice }) => slice === 5)).toHaveLength(2);
    await expect
      .poll(() => isNear(greyAt(stack), value(5)), { timeout: 4000 })
      .toBe(true);
  });

  test('an edit shows after an application looked at the requests of a loaded volume', async () => {
    series.answerAtOnce(true);
    const mpr = createPane('mpr');
    await openVolume(mpr);
    await expectSlices(mpr);
    const volume = getVolume();

    volume.getImageLoadRequests(0);
    expect(volume.loadStatus).toMatchObject({ loaded: true, loading: false });

    for (let j = 0; j < 32; j++) {
      for (let i = 0; i < 32; i++) {
        volume.voxelManager.setAtIJK(i, j, 3, 240);
      }
    }
    volume.modified();
    mpr.render();
    await expectSlices(
      mpr,
      expected.map((grey, slice) => (slice === 3 ? 240 : grey))
    );
    const state = mpr.getFidelityState?.();
    expect(JSON.stringify(state ?? {})).not.toContain('"loading"');
  });

  test('slices that fail around a cancel stay missing, and come with the next load', async () => {
    const mpr = createPane('mpr');
    await openVolume(mpr);
    const volume = getVolume();
    const { ends, stop } = countEnds();
    const fails = ({ slice }) => slice === 2 || slice === 9;
    await series.answer(fails, 'error');
    volume.cancelLoading();
    await series.answer(({ slice }) => slice > 5, 'error');
    expect(volume.loadStatus.loaded).toBe(false);
    expect(ends.count).toBe(0);

    const results: boolean[] = [];
    const load = () =>
      volume.load(({ success }: { success: boolean }) => results.push(success));
    load();
    await settle();
    await series.answer(fails, 'error');
    expect(results).toEqual([]);
    await series.finish();
    expect(results).toEqual([false]);
    expect(ends.count).toBe(1);
    await expectSlices(
      mpr,
      expected.map((grey, slice) => (fails({ slice }) ? 0 : grey))
    );

    load();
    await settle();
    expect(
      series
        .waiting()
        .map(({ slice }) => slice)
        .sort()
    ).toEqual([2, 9]);
    await series.finish();
    stop();
    expect(results).toEqual([false, true]);
    await expectSlices(mpr);
  });

  test('a load that was cancelled fills the pane in the order of the application', async () => {
    const mpr = createPane('mpr');
    await openVolume(mpr);
    const volume = getVolume();
    volume.cancelLoading();
    // What was on its way arrives, and the volume takes none of it.
    await series.answer(({ slice }) => slice < 3);
    expect(volume.getImageQuality(0)).toBeUndefined();

    [...volume.getImageLoadRequests(5)]
      .reverse()
      .forEach((request) =>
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
    const results: boolean[] = [];
    volume.load(({ success }: { success: boolean }) => results.push(success));
    await series.finish();

    expect(results).toEqual([true]);
    await expectSlices(mpr);
  });

  test('a volume made from the images of a cancelled load shows no copies', async () => {
    imageRetrieveMetadataProvider.add(
      VOLUME_ID,
      ProgressiveRetrieveImages.coarseInterleavedRetrieveStages
    );
    imageLoadPoolManager.setMaxSimultaneousRequests(RequestType.Thumbnail, 2);
    imageLoadPoolManager.setMaxSimultaneousRequests(RequestType.Prefetch, 2);
    const mpr = createPane('mpr');
    await openVolume(mpr);
    await series.answer();
    // The first frames of a page decode slowly: close the pane once each slice
    // has an image or the copy of a neighbour.
    await expect
      .poll(() => series.imageIds.every((id) => cache.getImage(id)))
      .toBe(true);
    engine.disableElement('mpr');
    cache.removeVolumeLoadObject(VOLUME_ID);
    await series.answer();
    const copies = series.imageIds.filter((id) => !cache.isLoaded(id));
    expect(copies.length).toBeGreaterThan(3);
    expect(copies.every((id) => cache.getImage(id))).toBe(true);
    imageRetrieveMetadataProvider.clear();

    series.answerAtOnce(true);
    await volumeLoader.createAndCacheVolumeFromImages(
      VOLUME_ID,
      series.imageIds
    );
    const again = createPane('again');
    await openVolume(again);
    await expectSlices(again);
  });

  test('an MPR shows every slice when a tool made the volume of the stack before', async () => {
    series.answerAtOnce(true);
    const viewport = createPane('pane');
    await openStack(viewport, 3);
    await settle();
    // What a threshold brush needs. Only the image on display is there.
    const volume = toolsUtilities.getOrCreateImageVolume(series.imageIds);
    expect(series.sent).toHaveLength(1);

    await viewport.setDisplaySets({
      displaySetId: 'stack',
      options: { renderBackend, orientation: OrientationAxis.SAGITTAL },
    });
    viewport.setDisplaySetAppearance('stack', {
      voiRange: { lower: 0, upper: 255 },
    });

    expect(cache.getVolume(viewport.getVolumeId())).toBe(volume);
    await expectSlices(viewport);
    expect(series.sent).toHaveLength(SLICES);
  });

  test('slices that a full cache refuses are missing until it has room', async () => {
    series.answerAtOnce(true);
    cache.setMaxCacheSize(8 * FRAME_BYTES);
    const mpr = createPane('mpr');
    await openVolume(mpr);
    const volume = getVolume();
    await expect.poll(() => volume.loadStatus.loading).toBe(false);
    expect(volume.loadStatus.loaded).toBe(false);
    const held = series.imageIds.map((id) => cache.isLoaded(id));
    expect(held.filter(Boolean)).toHaveLength(8);
    await expectSlices(
      mpr,
      expected.map((grey, slice) => (held[slice] ? grey : 0))
    );

    // Without room, a load fetches nothing.
    const { length } = series.sent;
    volume.load();
    await settle();
    expect(series.sent).toHaveLength(length);

    cache.setMaxCacheSize(maxCacheSize);
    volume.load();
    await expectSlices(mpr);
    expect(series.sent).toHaveLength(length + 4);
    expect(volume.loadStatus.loaded).toBe(true);
  });
});
