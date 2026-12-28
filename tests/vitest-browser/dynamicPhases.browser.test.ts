import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  cornerstoneStreamingDynamicImageVolumeLoader,
  displaySetRegistry,
  Enums,
  getConfiguration,
  imageLoadPoolManager,
  imageLoader,
  init as initCore,
  RenderingEngine,
  volumeLoader,
  type PlanarViewport,
  type StreamingDynamicImageVolume,
} from '@cornerstonejs/core';
import { utilities } from '@cornerstonejs/tools';
import {
  greyAt,
  registerHeldImageStack,
  type HeldImageStack,
} from './harness/heldImageStack';
import {
  registerWadoRsSeries,
  settle,
  SLICE_SPACING,
  type FrameRequest,
  type WadoRsSeries,
} from './harness/wadoRsSeries';

// Several panes over one 4D series that loads through the real WADO-RS loader,
// each pane on a phase of its own or on that of the volume, as the source or over
// a CT. The test answers each frame request, and reads the greys of the panes.

const { OrientationAxis, RequestType, ViewportType } = Enums;
const { AXIAL, SAGITTAL } = OrientationAxis;
const SIZE = 256;
const SLICES = 6;
const PHASES = 4;
const VOLUME_ID = 'dynamicPhases:pet';
const CT_GREY = 20;
/** The grey where a source has no data. */
const NOTHING = 0;
const value = (slice: number, phase: number) => 48 * phase + 6 * slice;
const maxNumRequests = { ...imageLoadPoolManager.maxNumRequests };
const THROTTLE_MS = 5000;

let series: WadoRsSeries;
let ct: HeldImageStack;
let engine: RenderingEngine | undefined;
let elements: HTMLDivElement[] = [];

beforeEach(() => {
  initCore();
  // Every frame of every phase is asked for at once, so that the test decides
  // which one comes first.
  imageLoadPoolManager.setMaxSimultaneousRequests(RequestType.Prefetch, 100);
  volumeLoader.registerVolumeLoader(
    'dynamicPhases',
    cornerstoneStreamingDynamicImageVolumeLoader
  );
  ct = registerHeldImageStack({
    name: 'ct',
    sliceCount: SLICES,
    value: () => CT_GREY,
    position: (slice) => slice * SLICE_SPACING,
  });
  series = registerWadoRsSeries({
    name: 'pet',
    slices: SLICES,
    phases: PHASES,
    frameOfReferenceUID: 'held-frame',
    value,
  });
  displaySetRegistry.add('ct', { imageIds: ct.imageIds });
  displaySetRegistry.add('pet', {
    imageIds: series.imageIds,
    volumeId: VOLUME_ID,
  });
});

afterEach(async () => {
  engine?.destroy();
  engine = undefined;
  Object.assign(imageLoadPoolManager.maxNumRequests, maxNumRequests);
  setThrottle(THROTTLE_MS);
  cache.purgeCache();
  await series.unregister();
  ct.unregister();
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  elements.forEach((element) => element.remove());
  elements = [];
});

/** How often the CPU draws a plane across the slices while its phase loads. */
function setThrottle(ms: number) {
  getConfiguration().rendering.planar.cpuVolume.volumeModifiedThrottleMs = ms;
}

const getVolume = () =>
  cache.getVolume(VOLUME_ID) as unknown as StreamingDynamicImageVolume;
const voiRange = { lower: 0, upper: 255 };
const isNear = (grey: number, wanted: number, tolerance = 2) =>
  Math.abs(grey - wanted) <= tolerance;
const of =
  (phase: number, ...slices: number[]) =>
  (request: FrameRequest) =>
    request.phase === phase &&
    (!slices.length || slices.includes(request.slice));

/** The centre of a slice of the volume. */
const onSlice = (slice: number) => ({
  slice: {
    kind: 'volumePoint' as const,
    sliceWorldPoint: [16, 16, slice * SLICE_SPACING] as [
      number,
      number,
      number,
    ],
  },
});

/** Waits until the panes show these greys, and fails with the ones they show. */
async function expectGreys(
  panes: Record<string, PlanarViewport>,
  wanted: Record<string, number>
) {
  const read = () =>
    Object.fromEntries(
      Object.entries(wanted).map(([name, grey]) => {
        const shown = greyAt(panes[name], 0.45, 0.45);

        return [name, isNear(shown, grey) ? grey : shown];
      })
    );

  await expect.poll(read, { timeout: 4000 }).toEqual(wanted);
}

/**
 * Waits until a sagittal pane shows these greys, one for each slice. A pixel can
 * lie a little off the centre of its slice, and then has some of the next one.
 */
async function expectAcross(viewport: PlanarViewport, wanted: number[]) {
  const read = () =>
    wanted.map((grey, slice) => {
      const [x, y] = viewport.worldToCanvas([15, 15, slice * SLICE_SPACING]);
      const shown = greyAt(viewport, x / SIZE, y / SIZE);

      return isNear(shown, grey, 4) ? grey : shown;
    });

  await expect.poll(read, { timeout: 4000 }).toEqual(wanted);
}

/** The greys of a phase that has these slices, all by default. */
const phaseGreys = (phase: number, slices = [0, 1, 2, 3, 4, 5]) =>
  Array.from({ length: SLICES }, (_, slice) =>
    slices.includes(slice) ? value(slice, phase) : NOTHING
  );

const BACKENDS = [
  ['a GPU slice', { renderBackend: 'gpu' }],
  ['a GPU texture', { renderBackend: 'gpu', textureMode: '3d' }],
  ['the CPU', { renderBackend: 'cpu' }],
] as const;

describe.each(BACKENDS)('panes over a 4D series on %s', (_name, backend) => {
  function createPane(viewportId: string) {
    engine ??= new RenderingEngine('dynamic-phases-engine');

    const element = document.createElement('div');

    element.style.width = element.style.height = `${SIZE}px`;
    document.body.appendChild(element);
    elements.push(element);
    engine.enableElement({ viewportId, type: ViewportType.PLANAR, element });

    return engine.getViewport<PlanarViewport>(viewportId);
  }

  async function openSource(
    name: string,
    phase?: number,
    { orientation = AXIAL, slice = 2 } = {}
  ) {
    const pane = createPane(name);

    await pane.setDisplaySets({
      displaySetId: 'pet',
      options: { ...backend, orientation },
    });
    pane.setDisplaySetAppearance('pet', { voiRange });
    pane.setViewState({
      dimensionGroupNumber: phase,
      ...(orientation === AXIAL && onSlice(slice)),
    });

    return pane;
  }

  /** The PET over a CT, on slice 2. */
  async function openFusion(name: string, phase?: number, orientation = AXIAL) {
    const pane = createPane(name);

    await pane.setDisplaySets(
      { displaySetId: 'ct', options: { ...backend, orientation } },
      { displaySetId: 'pet', options: { ...backend, role: 'overlay' } }
    );
    pane.setDisplaySetAppearance('ct', { voiRange });
    pane.setDisplaySetAppearance('pet', { voiRange, opacity: 1 });
    pane.setViewState({
      dimensionGroupNumber: phase,
      ...(orientation === AXIAL && onSlice(2)),
    });

    return pane;
  }

  test('draw their phase as soon as its frame is there, while the others load', async () => {
    const panes = {
      follows: await openSource('follows'),
      own1: await openSource('own1', 1),
      own3: await openSource('own3', 3),
      own4: await openSource('own4', 4),
    };
    const greys = {
      follows: NOTHING,
      own1: NOTHING,
      own3: NOTHING,
      own4: NOTHING,
    };

    // Another slice of the phase, and the slice in a phase that nobody shows.
    await series.answer(of(3, 4));
    await series.answer(of(2, 2));
    await expectGreys(panes, greys);

    await series.answer(of(4, 2));
    await expectGreys(panes, { ...greys, own4: value(2, 4) });
    await series.answer(of(3, 2));
    await expectGreys(panes, {
      ...greys,
      own3: value(2, 3),
      own4: value(2, 4),
    });
    await series.answer(of(1, 2));
    await expectGreys(panes, {
      follows: value(2, 1),
      own1: value(2, 1),
      own3: value(2, 3),
      own4: value(2, 4),
    });
    expect(getVolume().loadStatus.loading).toBe(true);

    await series.finish();
    expect(getVolume().loadStatus.loaded).toBe(true);
  });

  test('scroll, change phase and follow the volume on their own', async () => {
    const panes = {
      own: await openSource('own', 3),
      follows: await openSource('follows'),
    };
    await series.answer(of(3, 2));
    await expectGreys(panes, { own: value(2, 3), follows: NOTHING });

    panes.own.setViewState(onSlice(5));
    await expectGreys(panes, { own: NOTHING });
    await series.answer(of(3, 5));
    await expectGreys(panes, { own: value(5, 3) });

    // Same slice, another phase: nothing is delivered between the change and
    // the frame.
    panes.own.setViewState({ dimensionGroupNumber: 2 });
    await expectGreys(panes, { own: NOTHING });
    await series.answer(of(2, 5));
    await expectGreys(panes, { own: value(5, 2) });

    getVolume().dimensionGroupNumber = 3;
    await expectGreys(panes, { own: value(5, 2), follows: value(2, 3) });
    getVolume().dimensionGroupNumber = 4;
    await expectGreys(panes, { own: value(5, 2), follows: NOTHING });
    await series.answer(of(4, 2));
    await expectGreys(panes, { own: value(5, 2), follows: value(2, 4) });

    // Without a phase of its own again, the pane follows as well.
    await series.answer(of(4, 5));
    panes.own.setViewState({ dimensionGroupNumber: undefined });
    await expectGreys(panes, { own: value(5, 4), follows: value(2, 4) });
  });

  test('give the region window the voxels of their phase', async () => {
    const { extractWindowLevelRegionToolData: readRegion } =
      utilities.voi.windowLevel;
    const read = (pane: PlanarViewport) => {
      const { minPixelValue, maxPixelValue } = readRegion(pane);

      return [minPixelValue, maxPixelValue];
    };
    const own = await openSource('own', 3);
    const follows = await openSource('follows', undefined, {
      orientation: SAGITTAL,
    });

    await series.answer(of(3));
    await series.answer(of(1));
    await expectGreys({ own }, { own: value(2, 3) });
    await expectAcross(follows, phaseGreys(1));

    expect(read(own)).toEqual([value(2, 3), value(2, 3)]);
    expect(read(follows)).toEqual([value(0, 1), value(5, 1)]);
  });

  test('fill a plane across the slices with the slices of their phase', async () => {
    setThrottle(0);
    const own = await openSource('own', 3, { orientation: SAGITTAL });
    const follows = await openSource('follows', undefined, {
      orientation: SAGITTAL,
    });

    await series.answer(of(3, 1, 4));
    await series.answer(of(1, 0));
    await expectAcross(own, phaseGreys(3, [1, 4]));
    await expectAcross(follows, phaseGreys(1, [0]));

    await series.answer(of(3));
    await expectAcross(own, phaseGreys(3));
    await expectAcross(follows, phaseGreys(1, [0]));
  });

  test('show an overlay while its own phase has the slice, whichever phase the volume shows', async () => {
    const panes = {
      own: await openFusion('own', 3),
      follows: await openFusion('follows'),
    };
    const nothingYet = { own: CT_GREY, follows: CT_GREY };
    await expectGreys(panes, nothingYet);
    // The neighbour of the slice is another plane, and phase 2 another phase.
    await series.answer(of(3, 3));
    await series.answer(of(2, 2));
    await expectGreys(panes, nothingYet);

    await series.answer(of(3, 2));
    await expectGreys(panes, { own: value(2, 3), follows: CT_GREY });

    getVolume().dimensionGroupNumber = 2;
    await expectGreys(panes, { own: value(2, 3), follows: value(2, 2) });
    getVolume().dimensionGroupNumber = 4;
    await expectGreys(panes, { own: value(2, 3), follows: CT_GREY });
    panes.own.setZoom(1.3);
    await settle();
    await expectGreys(panes, { own: value(2, 3), follows: CT_GREY });

    await series.answer(of(4, 2));
    await expectGreys(panes, { own: value(2, 3), follows: value(2, 4) });
    panes.own.setViewState({ dimensionGroupNumber: 1 });
    await expectGreys(panes, { own: CT_GREY, follows: value(2, 4) });
    panes.own.setViewState({ dimensionGroupNumber: 2 });
    await expectGreys(panes, { own: value(2, 2), follows: value(2, 4) });
  });

  test('keep the overlay away from a plane across the slices until its phase is complete', async () => {
    const own = await openFusion('own', 3, SAGITTAL);
    await series.answer(of(1));
    await series.answer(of(3, 0, 1, 2, 3, 4));
    await expectAcross(own, new Array(SLICES).fill(CT_GREY));

    await series.answer(of(3, 5));
    await expectAcross(own, phaseGreys(3));
    expect(getVolume().isDimensionGroupLoaded(3)).toBe(true);
    expect(getVolume().loadStatus.loading).toBe(true);
  });

  test('keep what arrived before a cancel, and show the rest after the next load', async () => {
    const panes = {
      own: await openFusion('own', 3),
      other: await openFusion('other', 4),
    };
    await series.answer(of(3, 2));
    await expectGreys(panes, { own: value(2, 3), other: CT_GREY });
    getVolume().cancelLoading();
    // What was on its way reaches the cache, and completes no phase.
    await series.answer();
    await expectGreys(panes, { own: value(2, 3), other: CT_GREY });
    const complete = () =>
      [1, 2, 3, 4].filter((phase) => getVolume().isDimensionGroupLoaded(phase));
    expect(complete()).toEqual([]);

    getVolume().load();
    await series.finish();
    await expectGreys(panes, { own: value(2, 3), other: value(2, 4) });
    expect(complete()).toEqual([1, 2, 3, 4]);
  });

  test('leave a failed frame of their phase out, and take it from a retry', async () => {
    const panes = {
      own: await openFusion('own', 4),
      follows: await openFusion('follows'),
    };
    await series.answer(of(4, 2), 'error');
    await series.finish();
    expect(getVolume().loadStatus).toMatchObject({
      loaded: false,
      loading: false,
    });
    await expectGreys(panes, { own: CT_GREY, follows: value(2, 1) });
    expect([1, 4].map((n) => getVolume().isDimensionGroupLoaded(n))).toEqual([
      true,
      false,
    ]);

    // No delivery tells the pane to look again: only the volume moves.
    getVolume().dimensionGroupNumber = 4;
    await expectGreys(panes, { own: CT_GREY, follows: CT_GREY });
    getVolume().dimensionGroupNumber = 2;
    await expectGreys(panes, { own: CT_GREY, follows: value(2, 2) });
    panes.own.setViewState(onSlice(3));
    await expectGreys(panes, { own: value(3, 4) });
    panes.own.setViewState(onSlice(2));

    getVolume().load();
    await series.finish();
    await expectGreys(panes, { own: value(2, 4), follows: value(2, 2) });
    expect(getVolume().isDimensionGroupLoaded(4)).toBe(true);
  });

  test('draw nothing for the frames of the other phases', async () => {
    const axial = await openSource('axial', 3);
    const sagittal = await openSource('sagittal', 3, {
      orientation: SAGITTAL,
    });
    await series.answer(of(3));
    await expectGreys({ axial }, { axial: value(2, 3) });
    await expectAcross(sagittal, phaseGreys(3));
    const panes = { axial, sagittal };
    // The work of a view that comes to rest can draw once more.
    await expect
      .poll(() =>
        [axial, sagittal].some((pane) =>
          pane.getFidelityLines().some(({ qualityPending }) => qualityPending)
        )
      )
      .toBe(false);
    await settle();

    const draws: string[] = [];
    const stop = Object.entries(panes).map(([name, { element }]) => {
      const onDraw = () => draws.push(name);

      element.addEventListener(Enums.Events.IMAGE_RENDERED, onDraw);
      return () =>
        element.removeEventListener(Enums.Events.IMAGE_RENDERED, onDraw);
    });
    await series.answer(of(1));
    await series.answer(of(2));
    await settle();
    stop.forEach((remove) => remove());

    expect(getVolume().isDimensionGroupLoaded(2)).toBe(true);
    expect(draws).toEqual([]);
  });

  test('end on the voxels of their own phase, also at the edge of the picture', async () => {
    const pane = await openSource('own', 4, { orientation: SAGITTAL });
    const picture = async () => {
      pane.render();
      await new Promise((resolve) => setTimeout(resolve, 300));

      const source = pane.getCanvas();
      const copy = document.createElement('canvas');

      copy.width = source.width;
      copy.height = source.height;

      const context = copy.getContext('2d');

      context.drawImage(source, 0, 0);
      return context.getImageData(0, 0, copy.width, copy.height).data;
    };

    await series.finish();
    // Pixels larger than the voxels, some of them half beside the volume.
    pane.setZoom(0.613);
    expect(getVolume().dimensionGroupNumber).toBe(1);

    const own = await picture();

    pane.setViewState({ dimensionGroupNumber: undefined });
    getVolume().dimensionGroupNumber = 4;

    const follows = await picture();

    expect(follows.some((grey) => grey > 150 && grey < 255)).toBe(true);
    expect(
      own.filter((grey, index) => Math.abs(grey - follows[index]) > 1)
    ).toHaveLength(0);
  });

  test('call a pane complete when its phase is, and not only at the end of the load', async () => {
    const own = await openSource('own', 3);
    const follows = await openSource('follows');
    await series.answer(of(3));
    await expectGreys({ own }, { own: value(2, 3) });

    const isLoading = (pane: PlanarViewport) =>
      pane.getFidelityLines().some(({ qualityPending }) => qualityPending);
    // A CPU slice is also pending while the view comes to rest.
    await expect.poll(() => isLoading(own)).toBe(false);
    expect(isLoading(follows)).toBe(true);
    getVolume().dimensionGroupNumber = 3;
    await expect.poll(() => isLoading(follows)).toBe(false);
    own.setViewState({ dimensionGroupNumber: 2 });
    expect(isLoading(own)).toBe(true);
  });
});
