import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  eventTarget,
  imageLoader,
  init as coreInit,
  metaData,
  ProgressiveRetrieveImages,
  RenderingEngine,
  setRenderBackend,
  triggerEvent,
  utilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  CrosshairsTool,
  destroy,
  init,
  ReferenceCursors,
  ReferenceLinesTool,
  ScaleOverlayTool,
  SliceIntersectionTool,
  SynchronizerManager,
  synchronizers,
  ToolGroupManager,
} from '@cornerstonejs/tools';
import {
  registerHeldImageStack,
  type HeldImageStack,
  type HeldStackOptions,
} from './harness';

// Panes that are linked by a synchronizer or by a reference tool follow the
// picture of a pane: the image of a mount when it is in place, the image of a
// scroll when it is there, and nothing for an image that only gets better.

const { Events, OrientationAxis, ViewportType } = Enums;
const SIZE = 256;
const ENGINE = 'engine';

let stacks: HeldImageStack[] = [];
let engine: RenderingEngine | undefined;
let elements: HTMLDivElement[] = [];

beforeEach(() => {
  coreInit();
  init();
});

afterEach(() => {
  annotation.state.removeAllAnnotations();
  SynchronizerManager.destroy();
  ToolGroupManager.destroy();
  engine?.destroy();
  engine = undefined;
  cache.purgeCache();
  stacks.forEach((stack) => stack.unregister());
  stacks = [];
  displaySetRegistry.clear();
  utilities.imageRetrieveMetadataProvider.clear();
  imageLoader.unregisterAllImageLoaders();
  elements.forEach((element) => element.remove());
  elements = [];
  destroy();
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Long enough for a few frames and for images that wait for nothing. */
const settle = () => wait(120);

const idsOf = (viewport: Types.IViewport) => ({
  renderingEngineId: viewport.renderingEngineId,
  viewportId: viewport.id,
});

function addStack(options: HeldStackOptions & { name: string }) {
  const stack = registerHeldImageStack(options);

  stacks.push(stack);
  displaySetRegistry.add(options.name, { imageIds: stack.imageIds });

  return stack;
}

/** Loads every stack in two stages: a lossy image that never waits, and the full one. */
function loadInStages() {
  utilities.imageRetrieveMetadataProvider.add('stack', {
    ...ProgressiveRetrieveImages.sequentialRetrieveStages,
    retrieveOptions: { default: {}, singleFast: {}, singleFinal: {} },
  });
}

function createPane(viewportId: string) {
  engine ??= new RenderingEngine(ENGINE);

  const element = document.createElement('div');

  element.style.width = element.style.height = `${SIZE}px`;
  document.body.appendChild(element);
  elements.push(element);
  engine.enableElement({ viewportId, type: ViewportType.PLANAR, element });

  return engine.getViewport<PlanarViewport>(viewportId);
}

/** The place along z of the picture of an axial pane. */
const zOf = (viewport: PlanarViewport) =>
  metaData.get('imagePlaneModule', viewport.getCurrentImageId())
    ?.imagePositionPatient[2];

const round = (value: number) => Math.round(value * 100) / 100 + 0;

/** The zoom and the pan of a pane against its fit. */
const framingOf = (viewport: PlanarViewport) => ({
  zoom: round(viewport.getZoom()),
  pan: Array.from(viewport.getPan(), round),
});

/** Records the events of a pane from now on, each as its name and cause. */
function record(viewport: PlanarViewport, names: string[]) {
  const events: string[] = [];

  names.forEach((name) =>
    viewport.element.addEventListener(name, (evt) =>
      events.push(
        [
          name.replace('CORNERSTONE_', ''),
          (evt as CustomEvent).detail.cause,
        ].join(' ')
      )
    )
  );

  return events;
}

describe('A synchronizer of an application on the global event target', () => {
  test.each([
    ['its event', 'MY_EVENT', { eventSource: 'eventTarget' }],
    [
      'an auxiliary event',
      'OTHER_EVENT',
      { auxiliaryEvents: [{ name: 'MY_EVENT', source: 'eventTarget' }] },
    ],
  ] as const)(
    'follows %s until its last pane goes',
    (_name, eventName, options) => {
      const calls: string[] = [];
      const panes = ['a', 'b', 'c'].map(createPane);
      const synchronizer = SynchronizerManager.createSynchronizer(
        'custom',
        eventName,
        (_synchronizer, source, target) => {
          calls.push(`${source.viewportId} to ${target.viewportId}`);
        },
        options as Parameters<typeof SynchronizerManager.createSynchronizer>[3]
      );
      const fire = (viewportId: string) => {
        calls.length = 0;
        triggerEvent(eventTarget, 'MY_EVENT', {
          renderingEngineId: ENGINE,
          viewportId,
        });

        return [...calls];
      };

      panes.forEach((pane) => synchronizer.add(idsOf(pane)));
      expect(fire('a')).toEqual(['a to b', 'a to c']);

      engine.disableElement('c');
      expect(fire('a')).toEqual(['a to b']);

      synchronizer.remove(idsOf(panes[1]));
      synchronizer.addTarget(idsOf(panes[1]));
      expect(fire('a')).toEqual(['a to b']);
      expect(fire('b')).toEqual([]);

      engine.disableElement('a');
      expect(fire('a')).toEqual([]);
    }
  );
});

describe.each(['gpu', 'cpu'] as const)('Linked panes on the %s', (backend) => {
  async function mount(
    viewport: PlanarViewport,
    displaySetId: string,
    options: Record<string, unknown> = {}
  ) {
    await viewport.setDisplaySets({
      displaySetId,
      options: { renderBackend: backend, ...options },
    });
    await settle();
  }

  async function scrollTo(viewport: PlanarViewport, imageIdIndex: number) {
    void viewport.setImageIdIndex(imageIdIndex);
    await settle();
  }

  describe('the first NEW_IMAGE of a stack', () => {
    test('fires once, before the camera event of the mount, when the viewport answers for the image', async () => {
      const { imageIds } = addStack({ name: 'a' });
      const pane = createPane('a');
      const events = record(pane, [
        Events.NEW_IMAGE,
        Events.CAMERA_MODIFIED,
        Events.DISPLAY_SETS_CHANGED,
      ]);
      const answers: unknown[] = [];

      pane.element.addEventListener(Events.NEW_IMAGE, (evt) => {
        const { sliceIndex, numberOfSlices, imageId } = (evt as CustomEvent)
          .detail;

        answers.push({
          event: { sliceIndex, numberOfSlices, imageId },
          viewport: {
            sliceIndex: pane.getSliceIndex(),
            numberOfSlices: pane.getNumberOfSlices(),
            imageId: pane.getCurrentImageId(),
          },
          imageIds: pane.getImageIds(),
          displaySets: pane.getDisplaySets().length,
          frameOfReferenceUID: pane.getFrameOfReferenceUID(),
          hasImageData: Boolean(pane.getImageData()),
          z: pane.getResolvedView().toICamera().focalPoint[2],
        });
      });
      await mount(pane, 'a', { initialImageIdIndex: 5 });

      const shown = {
        sliceIndex: 5,
        numberOfSlices: imageIds.length,
        imageId: imageIds[5],
      };

      expect(answers).toEqual([
        {
          event: shown,
          viewport: shown,
          imageIds,
          displaySets: 1,
          frameOfReferenceUID: 'held-frame',
          hasImageData: true,
          z: 5,
        },
      ]);
      expect(events).toEqual([
        'NEW_IMAGE mount',
        'CAMERA_MODIFIED mount',
        'DISPLAY_SETS_CHANGED ',
      ]);
    });

    test('waits for the image of an initialViewReference', async () => {
      const { hold, release, imageIds } = addStack({ name: 'a' });
      const pane = createPane('a');
      const shown: string[] = [];

      pane.element.addEventListener(Events.NEW_IMAGE, (evt) => {
        const { cause, imageId } = (evt as CustomEvent).detail;

        shown.push(`${cause} ${imageIds.indexOf(imageId)}`);
      });
      hold(6);
      await mount(pane, 'a', {
        initialViewReference: {
          FrameOfReferenceUID: 'held-frame',
          cameraFocalPoint: [16, 16, 6],
        },
      });
      expect(shown).toEqual([]);

      release(6);
      await settle();
      expect(shown).toEqual(['mount 6']);
    });

    test('names the image on display when the one of an initialViewReference does not load', async () => {
      const { hold, fail, imageIds } = addStack({ name: 'a' });
      const pane = createPane('a');
      const shown: string[] = [];

      pane.element.addEventListener(Events.NEW_IMAGE, (evt) => {
        const { cause, imageId } = (evt as CustomEvent).detail;

        shown.push(`${cause} ${imageIds.indexOf(imageId)}`);
      });
      hold(6);
      await mount(pane, 'a', {
        initialViewReference: {
          FrameOfReferenceUID: 'held-frame',
          cameraFocalPoint: [16, 16, 6],
        },
      });
      fail(6);
      await settle();

      expect(shown).toEqual([
        `mount ${imageIds.indexOf(pane.getCurrentImageId())}`,
      ]);
      await scrollTo(pane, 2);
      expect(shown.slice(1)).toEqual(['navigation 2']);
    });

    test('fires once for a stack that a change of the render backend mounts again', async () => {
      const { imageIds } = addStack({ name: 'a' });
      const pane = createPane('a');

      setRenderBackend(backend);
      await pane.setDisplaySets({ displaySetId: 'a' });
      await scrollTo(pane, 5);

      const shown: string[] = [];

      pane.element.addEventListener(Events.NEW_IMAGE, (evt) => {
        const { cause, imageId } = (evt as CustomEvent).detail;

        shown.push(`${cause} ${imageIds.indexOf(imageId)}`);
      });

      try {
        setRenderBackend(backend === 'gpu' ? 'cpu' : 'gpu');
        await settle();
        expect(shown).toEqual(['mount 5']);
        expect(zOf(pane)).toBe(5);
      } finally {
        setRenderBackend('auto');
      }
    });

    test('tells a better stage from another image', async () => {
      loadInStages();

      const { hold, release } = addStack({ name: 'a' });
      const pane = createPane('a');
      const events = record(pane, [Events.NEW_IMAGE]);

      await mount(pane, 'a');
      events.length = 0;
      hold(3);
      await scrollTo(pane, 3);
      expect(events).toEqual(['NEW_IMAGE navigation']);

      release(3);
      await settle();
      expect(events).toEqual(['NEW_IMAGE navigation', 'NEW_IMAGE betterStage']);
    });
  });

  describe('the image slice synchronizer', () => {
    function link(...panes: PlanarViewport[]) {
      const synchronizer =
        synchronizers.createImageSliceSynchronizer('image slices');

      panes.forEach((pane) => synchronizer.add(idsOf(pane)));

      return synchronizer;
    }

    test('moves the others once when a series is opened', async () => {
      ['a', 'b'].forEach((name) => addStack({ name }));

      const [a, b] = ['a', 'b'].map(createPane);

      link(a, b);
      await mount(b, 'b');

      const moves = record(b, [Events.NEW_IMAGE]);
      const back = record(a, [Events.NEW_IMAGE]);

      await mount(a, 'a', { initialImageIdIndex: 5 });

      expect([zOf(a), zOf(b)]).toEqual([5, 5]);
      expect(moves).toEqual(['NEW_IMAGE navigation']);
      expect(back).toEqual(['NEW_IMAGE mount']);
    });

    test('moves nothing for a better stage of the image on display', async () => {
      loadInStages();

      const { hold, release } = addStack({ name: 'a' });

      addStack({ name: 'b' });

      const [a, b] = ['a', 'b'].map(createPane);
      const synchronizer =
        synchronizers.createImageSliceSynchronizer('image slices');

      synchronizer.addSource(idsOf(a));
      synchronizer.addTarget(idsOf(b));
      await mount(b, 'b');
      await mount(a, 'a');
      hold(4);
      await scrollTo(a, 4);
      expect(zOf(b)).toBe(4);

      await scrollTo(b, 7);
      release(4);
      await settle();
      expect([zOf(a), zOf(b)]).toEqual([4, 7]);
    });
  });

  describe('the camera position synchronizer', () => {
    function link(...panes: PlanarViewport[]) {
      const synchronizer =
        synchronizers.createCameraPositionSynchronizer('position');

      panes.forEach((pane) => synchronizer.add(idsOf(pane)));
    }

    /** Two stacks and an axial cut of a volume, all at z = 2. */
    async function openThree() {
      ['a', 'b', 'v'].forEach((name) => addStack({ name }));

      const [a, b, v] = ['a', 'b', 'v'].map(createPane);

      await mount(a, 'a', { initialImageIdIndex: 2 });
      await mount(b, 'b', { initialImageIdIndex: 2 });
      await mount(v, 'v', {
        initialImageIdIndex: 2,
        orientation: OrientationAxis.AXIAL,
      });
      expect([a, b, v].map((pane) => pane.getCurrentMode())).toEqual([
        'stack',
        'stack',
        'volume',
      ]);
      expect([a, b, v].map(zOf)).toEqual([2, 2, 2]);

      return [a, b, v];
    }

    test('moves a stack and a volume with each scroll of a stack, once', async () => {
      const [a, b, v] = await openThree();

      link(a, b, v);

      const moves = [a, b, v].map((pane) => record(pane, [Events.NEW_IMAGE]));

      for (const index of [3, 4, 5]) {
        await scrollTo(a, index);
        expect([a, b, v].map(zOf)).toEqual([index, index, index]);
      }

      await scrollTo(v, v.getSliceIndex() + 1);
      expect(new Set([a, b, v].map(zOf)).size).toBe(1);

      moves.forEach((events) =>
        expect(events).toEqual(Array(4).fill('NEW_IMAGE navigation'))
      );
    });

    test('moves the others when the image is there, and not for one that does not load', async () => {
      const [a, b, v] = await openThree();

      link(a, b, v);
      stacks[0].hold(5, 7);
      await scrollTo(a, 5);
      expect([b, v].map(zOf)).toEqual([2, 2]);

      stacks[0].release(5);
      await settle();
      expect([a, b, v].map(zOf)).toEqual([5, 5, 5]);

      await scrollTo(a, 7);
      stacks[0].fail(7);
      await settle();
      expect([a, b, v].map(zOf)).toEqual([5, 5, 5]);
    });

    test('keeps a stack of fine slices where it is when a coarse one answers it, and follows a scroll of the coarse one', async () => {
      addStack({ name: 'fine' });
      addStack({ name: 'coarse', sliceCount: 4, position: (z) => 3 * z });

      const [fine, coarse] = ['fine', 'coarse'].map(createPane);

      await mount(fine, 'fine');
      await mount(coarse, 'coarse');
      link(fine, coarse);

      const seen = [];

      for (const index of [1, 2, 3, 4, 5]) {
        await scrollTo(fine, index);
        seen.push([zOf(fine), zOf(coarse)]);
      }

      expect(seen).toEqual([
        [1, 0],
        [2, 3],
        [3, 3],
        [4, 3],
        [5, 6],
      ]);

      // The coarse stack goes away from the image it was asked for and back.
      await scrollTo(coarse, 3);
      expect([zOf(fine), zOf(coarse)]).toEqual([9, 9]);
      await scrollTo(coarse, 2);
      expect([zOf(fine), zOf(coarse)]).toEqual([6, 6]);

      // A pane that is opened again was asked for nothing yet.
      await scrollTo(fine, 3);
      expect(zOf(coarse)).toBe(3);
      await mount(coarse, 'coarse');
      expect([zOf(fine), zOf(coarse)]).toEqual([3, 0]);
      await scrollTo(fine, 9);
      expect(zOf(coarse)).toBe(9);
      await mount(coarse, 'coarse');
      await scrollTo(coarse, 3);
      expect([zOf(fine), zOf(coarse)]).toEqual([9, 9]);
      await scrollTo(fine, 5);
      expect(zOf(coarse)).toBe(6);
      await mount(coarse, 'coarse');
      await scrollTo(fine, 0);
      await scrollTo(coarse, 2);
      expect([zOf(fine), zOf(coarse)]).toEqual([6, 6]);
    });

    test('moves nothing for a better stage of the image on display', async () => {
      loadInStages();
      addStack({ name: 'fine' });
      addStack({ name: 'coarse', sliceCount: 4, position: (z) => 3 * z });

      const [fine, coarse] = ['fine', 'coarse'].map(createPane);

      await mount(fine, 'fine');
      await mount(coarse, 'coarse');
      link(fine, coarse);
      stacks[1].hold(1);
      await scrollTo(fine, 4);
      expect([zOf(fine), zOf(coarse)]).toEqual([4, 3]);

      stacks[1].release(1);
      await settle();
      expect([zOf(fine), zOf(coarse)]).toEqual([4, 3]);
    });

    test('keeps the zoom and the pan of a stack that scrolls when it was made after the zoom', async () => {
      const [a, b, v] = await openThree();

      a.setZoom(3);
      a.setPan([10, 5]);
      await settle();
      link(a, b, v);
      await scrollTo(a, 3);

      expect([a, b, v].map(framingOf)).toEqual(
        Array(3).fill({ zoom: 3, pan: [10, 5] })
      );
      expect([a, b, v].map(zOf)).toEqual([3, 3, 3]);
    });
  });

  describe.each([
    [
      'the zoom and pan synchronizer',
      () => synchronizers.createZoomPanSynchronizer('zoom and pan'),
    ],
    [
      'the view framing synchronizer',
      () =>
        synchronizers.createViewFramingSynchronizer('framing', {
          zoom: true,
          pan: true,
        }),
    ],
  ])('%s', (_name, create) => {
    async function openStacks(count: number) {
      const names = ['a', 'b', 'c'].slice(0, count);

      names.forEach((name) => addStack({ name }));

      const panes = names.map(createPane);

      for (const [index, pane] of panes.entries()) {
        await mount(pane, names[index]);
      }

      return panes;
    }

    test('gives the zoom and the pan of a stack that scrolls to the others, also when none is in step', async () => {
      const [a, b, c] = await openStacks(3);

      a.setZoom(3);
      a.setPan([10, 5]);
      await settle();

      const synchronizer = create();

      [a, b, c].forEach((pane) => synchronizer.add(idsOf(pane)));
      await scrollTo(a, 1);

      expect([a, b, c].map(framingOf)).toEqual(
        Array(3).fill({ zoom: 3, pan: [10, 5] })
      );
      expect([a, b, c].map(zOf)).toEqual([1, 0, 0]);
    });

    test('writes a pane once for a scroll that a slice synchronizer passes on, and draws it as often as a pane alone', async () => {
      const [a, b, alone] = await openStacks(3);
      const zoom = create();
      const slices = synchronizers.createImageSliceSynchronizer('image slices');

      [a, b].forEach((pane) =>
        [zoom, slices].forEach((synchronizer) => synchronizer.add(idsOf(pane)))
      );
      [a, alone].forEach((pane) => pane.setZoom(2));

      const scrollBoth = async (imageIdIndex: number) => {
        void alone.setImageIdIndex(imageIdIndex);
        await scrollTo(a, imageIdIndex);
        // The picture at rest of a linear image is drawn a little later.
        await wait(300);
      };

      await scrollBoth(1);

      const panes = [a, b, alone];
      const events = panes.map((pane) => ({
        camera: record(pane, [Events.CAMERA_MODIFIED]),
        draws: record(pane, [Events.IMAGE_RENDERED]),
      }));

      await scrollBoth(2);

      expect(panes.map(zOf)).toEqual([2, 2, 2]);
      expect(panes.map(framingOf)).toEqual(
        Array(3).fill({ zoom: 2, pan: [0, 0] })
      );
      expect(events.map(({ camera }) => camera.length)).toEqual([1, 1, 1]);
      expect(events.map(({ draws }) => draws.length)).toEqual(
        Array(3).fill(events[2].draws.length)
      );
    });

    test('still gives a pane that is resized the zoom of the group', async () => {
      const [a, b] = await openStacks(2);
      const synchronizer = create();

      [a, b].forEach((pane) => synchronizer.add(idsOf(pane)));
      a.setZoom(2);
      await settle();
      expect(framingOf(b).zoom).toBe(2);

      const events = record(a, [Events.CAMERA_MODIFIED]);

      a.element.style.height = `${SIZE / 2}px`;
      engine.resize(true);
      await settle();

      expect(events[0]).toBe('CAMERA_MODIFIED resize');
      expect([a, b].map((pane) => framingOf(pane).zoom)).toEqual([2, 2]);
    });
  });

  describe('a pane with a pan of its own (syncPan false)', () => {
    async function openTwo() {
      ['a', 'b'].forEach((name) => addStack({ name }));

      const [a, b] = ['a', 'b'].map(createPane);

      await mount(a, 'a');
      await mount(b, 'b');

      const synchronizer =
        synchronizers.createZoomPanSynchronizer('zoom and pan');

      [a, b].forEach((pane) => synchronizer.add(idsOf(pane)));
      synchronizer.setOptions('b', { syncPan: false });
      a.setZoom(3);
      a.setPan([10, 5]);
      await settle();
      expect([a, b].map(framingOf)).toEqual([
        { zoom: 3, pan: [10, 5] },
        { zoom: 3, pan: [0, 0] },
      ]);

      return [a, b];
    }

    test('leaves the pan of the other pane at a scroll of either', async () => {
      const [a, b] = await openTwo();

      for (const pane of [a, b]) {
        await scrollTo(pane, 1);
        expect([a, b].map(framingOf)).toEqual([
          { zoom: 3, pan: [10, 5] },
          { zoom: 3, pan: [0, 0] },
        ]);
      }
    });

    test('keeps the pan of a pane that is resized as a pane alone does', async () => {
      const [a] = await openTwo();

      addStack({ name: 'alone' });

      const alone = createPane('alone');

      await mount(alone, 'alone');
      alone.setZoom(3);
      alone.setPan([10, 5]);
      [a, alone].forEach(({ element }) => {
        element.style.height = `${SIZE / 2}px`;
      });
      engine.resize(true);
      await settle();

      expect(framingOf(a).pan).not.toEqual([0, 0]);
      expect(framingOf(a)).toEqual(framingOf(alone));
    });

    test('leaves the pan of the other pane when a slice synchronizer moves both', async () => {
      const [a, b] = await openTwo();
      const slices = synchronizers.createImageSliceSynchronizer('image slices');

      [a, b].forEach((pane) => slices.add(idsOf(pane)));

      for (const index of [1, 2]) {
        await scrollTo(a, index);
        expect([a, b].map(zOf)).toEqual([index, index]);
        expect([a, b].map(framingOf)).toEqual([
          { zoom: 3, pan: [10, 5] },
          { zoom: 3, pan: [0, 0] },
        ]);
      }
    });
  });

  describe('a pane that is not there yet', () => {
    // One pane whose rendering engine has it later, and one whose rendering
    // engine does not exist.
    const absent = [
      { renderingEngineId: ENGINE, viewportId: 'later' },
      { renderingEngineId: 'engine of later', viewportId: 'later' },
    ];

    async function openAround(
      create: () => ReturnType<typeof synchronizers.createZoomPanSynchronizer>,
      options: Record<string, unknown> = {}
    ) {
      ['a', 'c', 'later'].forEach((name) => addStack({ name }));

      const [a, c] = ['a', 'c'].map(createPane);

      await mount(a, 'a', options);
      await mount(c, 'c', options);

      const synchronizer = create();

      [idsOf(a), ...absent, idsOf(c)].forEach((ids) => synchronizer.add(ids));

      return [a, c];
    }

    test('stops no window of the others', async () => {
      const voiRange = { lower: -10, upper: 400 };
      const [a, c] = await openAround(() =>
        synchronizers.createVOISynchronizer('window')
      );

      a.setDisplaySetAppearance('a', { voiRange });
      expect(c.getDisplaySetAppearance('c').voiRange).toEqual(voiRange);
    });

    test('stops no slab of the others', async () => {
      const [a, c] = await openAround(
        () => synchronizers.createSlabThicknessSynchronizer('slab'),
        { orientation: OrientationAxis.AXIAL }
      );

      a.setDisplaySetAppearance('a', { slabThickness: 4 });
      expect(c.getDisplaySetAppearance('c').slabThickness).toBe(4);
    });

    test('stops no zoom and no slice of the others, and joins them when it opens', async () => {
      const [a, c] = await openAround(() =>
        synchronizers.createCameraPositionSynchronizer('position')
      );
      const slices = synchronizers.createImageSliceSynchronizer('image slices');

      [idsOf(a), ...absent, idsOf(c)].forEach((ids) => slices.add(ids));
      a.setZoom(2);
      await scrollTo(a, 4);
      expect([zOf(c), framingOf(c).zoom]).toEqual([4, 2]);

      const later = createPane('later');

      await mount(later, 'later');
      expect(framingOf(later).zoom).toBe(2);
      a.setZoom(3);
      expect(framingOf(later).zoom).toBe(3);
    });

    test.each([
      () => synchronizers.createZoomPanSynchronizer('zoom and pan'),
      () => synchronizers.createViewFramingSynchronizer('framing'),
    ])('stops no framing of the others (%#)', async (create) => {
      const [a, c] = await openAround(create);

      a.setZoom(2);
      await settle();
      expect(framingOf(c).zoom).toBe(2);
    });
  });

  describe('the reference tools', () => {
    /** An axial stack, and a sagittal cut of a volume at its side. */
    async function openWithSide(options: HeldStackOptions = {}) {
      const stack = addStack({
        name: 'axial',
        size: 32,
        sliceCount: 32,
        ...options,
      });

      addStack({ name: 'side', size: 32, sliceCount: 32 });

      const [axial, side] = ['axial', 'side'].map(createPane);

      await mount(axial, 'axial', { initialImageIdIndex: 10 });
      await mount(side, 'side', { orientation: OrientationAxis.SAGITTAL });
      expect(axial.getCurrentMode()).toBe('stack');

      return { stack, axial, side };
    }

    function addToolGroup(
      Tool: { toolName: string },
      panes: PlanarViewport[],
      configuration = {}
    ) {
      addTool(Tool);

      const group = ToolGroupManager.createToolGroup('tools');

      group.addTool(Tool.toolName, configuration);
      panes.forEach(({ id }) => group.addViewport(id, ENGINE));

      return group;
    }

    /** The places along z of the horizontal lines that a side pane shows. */
    const linesOn = (side: PlanarViewport) =>
      Array.from(side.element.querySelectorAll('svg line'), (line) => {
        const [y1, y2] = ['y1', 'y2'].map((name) =>
          Number(line.getAttribute(name))
        );

        return Math.abs(y1 - y2) < 1e-3
          ? round(side.canvasToWorld([SIZE / 2, y1])[2])
          : undefined;
      }).filter((z) => z !== undefined);

    test('a reference line follows the picture of a stack', async () => {
      const { stack, axial, side } = await openWithSide();

      addToolGroup(ReferenceLinesTool, [axial, side], {
        sourceViewportId: 'axial',
      }).setToolEnabled(ReferenceLinesTool.toolName);
      await settle();
      expect(linesOn(side)).toEqual([10]);

      for (const index of [11, 12, 13]) {
        await scrollTo(axial, index);
        expect(linesOn(side)).toEqual([index]);
      }

      stack.hold(20, 21);
      await scrollTo(axial, 20);
      expect(linesOn(side)).toEqual([13]);
      stack.release(20);
      await settle();
      expect(linesOn(side)).toEqual([20]);

      await scrollTo(axial, 21);
      stack.fail(21);
      await settle();
      expect(linesOn(side)).toEqual([20]);
    });

    test('a reference line starts at the image of an initialViewReference that comes late', async () => {
      const { stack, axial, side } = await openWithSide();

      addToolGroup(ReferenceLinesTool, [axial, side], {
        sourceViewportId: 'axial',
      }).setToolEnabled(ReferenceLinesTool.toolName);
      stack.hold(25);
      await mount(axial, 'axial', {
        initialViewReference: {
          FrameOfReferenceUID: 'held-frame',
          cameraFocalPoint: [16, 16, 25],
        },
      });
      stack.release(25);
      await settle();

      expect(zOf(axial)).toBe(25);
      expect(linesOn(side)).toEqual([25]);
    });

    test('a slice intersection follows the picture of a stack', async () => {
      const { stack, axial, side } = await openWithSide();

      addToolGroup(SliceIntersectionTool, [axial, side]).setToolEnabled(
        SliceIntersectionTool.toolName
      );
      await settle();
      expect(linesOn(side)).toEqual([10]);

      stack.hold(14);
      await scrollTo(axial, 14);
      expect(linesOn(side)).toEqual([10]);
      stack.release(14);
      await settle();
      expect(linesOn(side)).toEqual([14]);
    });

    test('a slice intersection that left a zoomed pane comes back', async () => {
      const { axial, side } = await openWithSide();

      addToolGroup(SliceIntersectionTool, [axial, side]).setToolEnabled(
        SliceIntersectionTool.toolName
      );
      side.setZoom(4);
      await settle();

      const shown = [];

      for (const index of [16, 4, 3, 15, 30, 17]) {
        await scrollTo(axial, index);
        shown.push(...(linesOn(side).length ? linesOn(side) : ['none']));
      }

      expect(shown).toEqual([16, 'none', 'none', 15, 'none', 17]);
    });

    test('the crosshairs follow a stack that misses a slice', async () => {
      const { stack, axial, side } = await openWithSide({
        position: (slice) => (slice < 20 ? slice : slice + 1),
      });
      const group = addToolGroup(CrosshairsTool, [axial, side]);

      group.setToolActive(CrosshairsTool.toolName);
      await settle();
      expect(axial.getCurrentMode()).toBe('stack');

      const tool = group.getToolInstance(CrosshairsTool.toolName);
      const centres = [];

      for (const index of [11, 12, 25]) {
        await scrollTo(axial, index);
        centres.push(round(tool.toolCenter[2]));
      }

      expect(centres).toEqual([11, 12, 26]);

      stack.hold(8);
      await scrollTo(axial, 8);
      expect(round(tool.toolCenter[2])).toBe(26);
      stack.release(8);
      await settle();
      expect(round(tool.toolCenter[2])).toBe(8);
      expect(linesOn(side).every((z) => z === 8)).toBe(true);
    });

    test('a scale bar has the size of the picture of a stack', async () => {
      addStack({ name: 'a', spacing: (slice) => (slice > 4 ? 10 : 1) });

      const pane = createPane(`scale on the ${backend}`);

      await mount(pane, 'a');
      addToolGroup(ScaleOverlayTool, [pane], {
        viewportId: pane.id,
      }).setToolEnabled(ScaleOverlayTool.toolName);
      await settle();

      const label = () =>
        pane.element.querySelector('svg text')?.textContent.trim();

      expect(label()).toBe('10 mm');
      await scrollTo(pane, 5);
      expect(label()).toBe('10 cm');
    });

    test('a reference cursor under a pointer at rest follows the picture of a stack', async () => {
      const { stack, axial, side } = await openWithSide();
      const group = addToolGroup(ReferenceCursors, [axial, side], {
        positionSync: false,
        displayThreshold: 100,
      });

      group.setToolActive(ReferenceCursors.toolName);

      const { left, top } = axial.element.getBoundingClientRect();

      for (const offset of [0, 1, 2]) {
        axial.element.dispatchEvent(
          new MouseEvent('mousemove', {
            clientX: left + 100 + offset,
            clientY: top + 80,
            bubbles: true,
          })
        );
        await wait(20);
      }

      /** The place along z of the cursor on the side pane: between its upper and its lower line. */
      const cursorOnSide = () => {
        const ys = Array.from(
          side.element.querySelectorAll('svg line'),
          (line) => ['y1', 'y2'].map((name) => Number(line.getAttribute(name)))
        ).flat();

        return ys.length
          ? round(
              side.canvasToWorld([
                SIZE / 2,
                (Math.min(...ys) + Math.max(...ys)) / 2,
              ])[2]
            )
          : undefined;
      };

      await settle();
      expect(cursorOnSide()).toBe(10);

      for (const index of [11, 12, 20]) {
        await scrollTo(axial, index);
        expect(cursorOnSide()).toBe(index);
      }

      stack.hold(5);
      await scrollTo(axial, 5);
      expect(cursorOnSide()).toBe(20);
      stack.release(5);
      await settle();
      expect(cursorOnSide()).toBe(5);
    });
  });
});
