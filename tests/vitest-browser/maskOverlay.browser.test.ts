import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  getEnabledElement,
  imageLoader,
  init as coreInit,
  ProgressiveRetrieveImages,
  RenderingEngine,
  utilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  addTool,
  context,
  CrosshairsTool,
  destroy,
  Enums as ToolEnums,
  init,
  segmentation,
  synchronizers,
  ToolGroupManager,
} from '@cornerstonejs/tools';
import {
  dispatchMouseDownOnElement,
  dispatchMouseMoveOnDocument,
  dispatchMouseUpOnDocument,
  mouseMove,
  registerHeldImageStack,
  type HeldImageStack,
  type HeldStackOptions,
} from './harness';

// A mask has its colours from the style of its segmentation. Whatever happens
// to the pane or to the picture under it, the mask stays that colour, on its
// own picture, and the appearance of its display set only hides or dims it.

const { OrientationAxis, ViewportStatus, ViewportType } = Enums;
const SIZE = 128;
const MASK: Types.RGB = [255, 0, 0];
const GREY = 80;
const COUNT = 32;

let stacks: HeldImageStack[] = [];
let engine: RenderingEngine | undefined;
let elements: HTMLDivElement[] = [];

beforeEach(() => {
  coreInit();
  init();
});

afterEach(() => {
  segmentation.removeAllSegmentations();
  ToolGroupManager.destroy();
  engine?.destroy();
  engine = undefined;
  cache.purgeCache();
  stacks.forEach((stack) => stack.unregister());
  stacks = [];
  utilities.imageRetrieveMetadataProvider.clear();
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  elements.forEach((element) => element.remove());
  elements = [];
  destroy();
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function addStack(options: HeldStackOptions = {}) {
  const name = options.name ?? 'ct';
  const stack = registerHeldImageStack({
    sliceCount: COUNT,
    value: () => GREY,
    ...options,
    name,
  });

  stacks.push(stack);
  displaySetRegistry.add(name, { imageIds: stack.imageIds });

  return stack;
}

function createPane(viewportId = 'pane') {
  engine ??= new RenderingEngine('engine');

  const element = document.createElement('div');

  element.style.width = element.style.height = `${SIZE}px`;
  element.style.float = 'left';
  document.body.appendChild(element);
  elements.push(element);
  engine.enableElement({ viewportId, type: ViewportType.PLANAR, element });

  return engine.getViewport<PlanarViewport>(viewportId);
}

/** Shows only the fill, half as strong as the picture, so a colour says all. */
function fillOnly(viewport: PlanarViewport) {
  context.forViewport(viewport).setDefaultStyle('Labelmap', {
    renderOutline: false,
    renderFill: true,
    fillAlpha: 0.5,
  });
}

function addSegmentation(data: Record<string, unknown>) {
  segmentation.addSegmentations([
    {
      segmentationId: 'mask',
      segments: { 1: { color: MASK } },
      representation: {
        type: ToolEnums.SegmentationRepresentations.Labelmap,
        data,
      },
    },
  ] as never);

  return segmentation.get('mask');
}

/** A mask over the middle of every image, or only of those of `slices`. */
function addMask({ imageIds }: HeldImageStack, slices?: number[]) {
  const images = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);

  images.forEach(({ voxelManager, width, height }, slice) => {
    if (slices && !slices.includes(slice)) return;
    for (let y = height / 4; y < (height * 3) / 4; y++) {
      for (let x = width / 4; x < (width * 3) / 4; x++) {
        voxelManager.setAtIndex(y * width + x, 1);
      }
    }
  });

  return addSegmentation({
    imageIds: images.map(({ imageId }) => imageId),
    referencedImageIds: imageIds,
  });
}

/** The colour of a point of the pane that every mask of these tests covers. */
function colourAt(
  viewport: PlanarViewport,
  x = 0.32,
  y = 0.32,
  canvas = viewport.getCanvas()
) {
  const copy = document.createElement('canvas');

  copy.width = canvas.width;
  copy.height = canvas.height;

  const context2d = copy.getContext('2d');

  context2d.drawImage(canvas, 0, 0);

  return Array.from(
    context2d.getImageData(
      Math.floor(canvas.width * x),
      Math.floor(canvas.height * y),
      1,
      1
    ).data
  );
}

/** Names a colour: the picture, the mask over it, or what else is there. */
function nameOf([red, green, blue, alpha]: number[], opacity = 0.5): string {
  const is = (colour: number[]) =>
    [red, green, blue].every((value, i) => Math.abs(value - colour[i]) <= 3);

  if (!alpha) return 'empty';
  if (is([GREY, GREY, GREY])) return 'picture';
  if (is(MASK.map((value) => GREY + (value - GREY) * opacity))) return 'mask';

  return `${red},${green},${blue}`;
}

const look = (viewport: PlanarViewport, opacity?: number) =>
  nameOf(colourAt(viewport), opacity);

function maskIdOf(viewport: PlanarViewport) {
  return viewport.getActors().find(({ representationUID }) => representationUID)
    ?.displaySetId;
}

/** Every picture that the browser shows while `act` runs, each once. */
async function picturesDuring(
  viewport: PlanarViewport,
  act: () => Promise<unknown>
) {
  const pictures = new Set<string>();
  let watching = true;
  const watch = () => {
    pictures.add(look(viewport));
    if (watching) requestAnimationFrame(watch);
  };

  requestAnimationFrame(watch);
  await act();
  watching = false;

  return [...pictures];
}

describe.each(['gpu', 'cpu'] as const)('A mask on the %s', (renderBackend) => {
  async function mount(
    viewport: PlanarViewport,
    options: Record<string, unknown> = {},
    displaySetId = 'ct'
  ) {
    await viewport.setDisplaySets({
      displaySetId,
      options: {
        renderBackend,
        appearance: { voiRange: { lower: 0, upper: 255 } },
        ...options,
      },
    });
    fillOnly(viewport);
  }

  const shows = (viewport: PlanarViewport, name: string, opacity?: number) =>
    expect
      .poll(() => look(viewport, opacity), { interval: 20, timeout: 3000 })
      .toBe(name);

  /** The panes that draw a mask in their own way. */
  const panes = {
    'the images of its stack': async () => {
      const stack = addStack();
      const viewport = createPane();

      await mount(viewport, { initialImageIdIndex: 4 });

      return { viewport, mask: addMask(stack) };
    },
    'a stack of another series': async () => {
      addStack();
      const other = addStack({ name: 'pt', modality: 'PT', size: 16 });
      const viewport = createPane();

      await mount(viewport, { initialImageIdIndex: 4 });

      return { viewport, mask: addMask(other) };
    },
    'a stack with the planes of another series': async () => {
      addStack();
      const other = addStack({ name: 'pt', modality: 'PT' });
      const viewport = createPane();

      await mount(viewport, { initialImageIdIndex: 4 });

      return { viewport, mask: addMask(other) };
    },
    'a volume': async () => {
      const stack = addStack();
      const viewport = createPane();

      await mount(viewport, { orientation: OrientationAxis.CORONAL });

      return { viewport, mask: addMask(stack) };
    },
  };
  const names = Object.keys(panes) as Array<keyof typeof panes>;

  async function open(name: keyof typeof panes) {
    const pane = await panes[name]();

    await shows(pane.viewport, 'mask');

    return pane;
  }

  test.each(names)(
    'keeps its colour when a slab is set and cleared, on %s',
    async (name) => {
      const { viewport } = await open(name);

      // What a slab handle and the slab synchronizer write to every layer.
      for (const slabThickness of [0.1, 0, 0.05, undefined]) {
        viewport
          .getDisplaySets()
          .forEach(({ displaySetId }) =>
            viewport.setDisplaySetAppearance(displaySetId, { slabThickness })
          );
        await wait(60);
        await shows(viewport, 'mask');
      }

      viewport.scroll(3);
      await wait(100);
      await shows(viewport, 'mask');
    }
  );

  test.each(names)(
    'is hidden and dimmed by the appearance of its display set, on %s',
    async (name) => {
      const { viewport } = await open(name);
      const set = (appearance: Record<string, unknown>) =>
        viewport.setDisplaySetAppearance(maskIdOf(viewport), appearance);

      set({ visible: false });
      await shows(viewport, 'picture');
      set({ visible: true });
      await shows(viewport, 'mask');
      set({ opacity: 0.5 });
      await shows(viewport, 'mask', 0.25);
      set({ opacity: 0 });
      await shows(viewport, 'picture');
      set({ opacity: undefined });
      await shows(viewport, 'mask');
    }
  );

  test.each([false, true])(
    'dims the outline of a mask with its fill, with smooth edges: %s',
    async (smoothEdges) => {
      const { viewport, mask } = await open('the images of its stack');

      mask.display.forViewport(viewport).setStyle({
        renderOutline: true,
        outlineWidth: 6,
        outlineOpacity: 1,
        smoothEdges,
      });
      // The mask starts at a quarter of the pane.
      const outline = () => {
        const [red, green] = colourAt(viewport, 0.27, 0.5);

        return red - green;
      };
      const isNear = async (value: number) =>
        expect
          .poll(() => Math.abs(outline() - value), {
            interval: 20,
            timeout: 3000,
          })
          .toBeLessThan(6);

      await isNear(255);
      viewport.setDisplaySetAppearance(maskIdOf(viewport), { opacity: 0.5 });
      await isNear(255 / 2);
      viewport.setDisplaySetAppearance(maskIdOf(viewport), { opacity: 0 });
      await isNear(0);
    }
  );

  test.each(names)(
    'stays hidden and dimmed on the next image and in a new style, on %s',
    async (name) => {
      const { viewport, mask } = await open(name);
      const set = (appearance: Record<string, unknown>) =>
        viewport.setDisplaySetAppearance(maskIdOf(viewport), appearance);
      const change = async () => {
        viewport.scroll(1);
        await wait(120);
        mask.display.forViewport(viewport).setStyle({ fillAlpha: 0.4 });
        await wait(120);
        mask.display.forViewport(viewport).setStyle({ fillAlpha: 0.5 });
        await wait(120);
      };

      set({ visible: false });
      await change();
      expect(look(viewport)).toBe('picture');
      set({ visible: true, opacity: 0.5 });
      await change();
      expect(look(viewport, 0.25)).toBe('mask');
    }
  );

  test.each(names)(
    'stays hidden by its segmentation when a slab is set, on %s',
    async (name) => {
      const { viewport, mask } = await open(name);

      mask.display.forViewport(viewport).setVisible(false);
      await shows(viewport, 'picture');
      viewport
        .getDisplaySets()
        .forEach(({ displaySetId }) =>
          viewport.setDisplaySetAppearance(displaySetId, { slabThickness: 0.1 })
        );
      await wait(150);
      expect(look(viewport)).toBe('picture');

      mask.display.forViewport(viewport).setVisible(true);
      await shows(viewport, 'mask');
    }
  );

  describe('in an MPR', () => {
    async function openMpr() {
      const stack = addStack();
      const viewports = [
        OrientationAxis.AXIAL,
        OrientationAxis.SAGITTAL,
        OrientationAxis.CORONAL,
      ].map((orientation) => ({
        orientation,
        viewport: createPane(orientation),
      }));

      for (const { orientation, viewport } of viewports) {
        await mount(viewport, { orientation });
      }
      addMask(stack);
      for (const { viewport } of viewports) await shows(viewport, 'mask');

      return viewports.map(({ viewport }) => viewport);
    }

    test('keeps its colour while the slab handle of a crosshair is dragged', async () => {
      const viewports = await openMpr();
      const [axial, , coronal] = viewports;
      const looks = () => viewports.map((viewport) => look(viewport));

      addTool(CrosshairsTool);
      const group = ToolGroupManager.createToolGroup('mpr');
      viewports.forEach(({ id }) => group.addViewport(id, engine.id));
      group.addTool(CrosshairsTool.toolName, {
        getReferenceLineControllable: () => true,
        getReferenceLineDraggableRotatable: () => true,
        getReferenceLineSlabThicknessControlsOn: () => true,
      });
      group.setToolActive(CrosshairsTool.toolName, {
        bindings: [{ mouseButton: ToolEnums.MouseBindings.Primary }],
      });
      engine.render();
      await wait(200);

      // The handles that the axial pane has for the slab of the coronal one.
      const tool = group.getToolInstance(CrosshairsTool.toolName);
      const { data } = tool
        ._getAnnotations(getEnabledElement(axial.element))
        .find(({ data }) => data.viewportId === axial.id);
      const { slabThicknessPoints } = data.handles as unknown as {
        slabThicknessPoints: Array<[Types.Point3, { id: string }]>;
      };
      const [handle] = slabThicknessPoints.find(
        ([, { id }]) => id === coronal.id
      );
      const [x, y] = axial.worldToCanvas(handle).map(Math.round);
      const slabOf = () =>
        coronal.getDisplaySetAppearance()?.slabThickness ?? 0;
      const drag = async (offset: number) => {
        dispatchMouseMoveOnDocument(axial.element, [x, y + offset], 1);
        await wait(60);
      };
      let widest = 0;

      mouseMove(axial.element, [x, y]);
      dispatchMouseDownOnElement(axial.element, [x, y], 1);
      for (const offset of [-5, -10, -20, -10, -5, 0, 1, 0, 1]) {
        await drag(offset);
        widest = Math.max(widest, slabOf());
      }
      dispatchMouseUpOnDocument(axial.element, [x, y]);
      await wait(150);

      // The handle was really held, and the slab is off again.
      expect(widest).toBeGreaterThan(5);
      expect(slabOf()).toBeLessThan(1);
      expect(looks()).toEqual(['mask', 'mask', 'mask']);

      tool.resetCrosshairs();
      await wait(150);
      expect(looks()).toEqual(['mask', 'mask', 'mask']);
      viewports.forEach((viewport) => viewport.scroll(2));
      await wait(150);
      expect(looks()).toEqual(['mask', 'mask', 'mask']);
    });

    test('keeps its colour when the slab of another pane is synchronized', async () => {
      const [first, second] = await openMpr();
      const synchronizer =
        synchronizers.createSlabThicknessSynchronizer('slab');
      const pane = ({ id }: PlanarViewport) => ({
        renderingEngineId: engine.id,
        viewportId: id,
      });

      synchronizer.addSource(pane(first));
      synchronizer.addTarget(pane(second));

      for (const slabThickness of [0.1, 10, 0.05]) {
        first.setDisplaySetAppearance({ slabThickness });
        await wait(150);
        expect(second.getDisplaySetAppearance().slabThickness).toBe(
          slabThickness
        );
        expect([first, second].map((pane) => look(pane))).toEqual([
          'mask',
          'mask',
        ]);
      }
    });
  });

  // Images that the test holds back leave a picture of an earlier stage.
  const stages = {
    'the volume of a series whose neighbours fill in': {
      key: 'volume',
      configuration: {
        ...ProgressiveRetrieveImages.interleavedRetrieveStages,
        retrieveOptions: { default: {}, multipleFast: {}, multipleFinal: {} },
      },
      // The middle image comes first, and its copy is shown as image 17.
      start: 17,
      arrived: [0, 16, COUNT - 1],
      options: { orientation: OrientationAxis.AXIAL },
      source: 'ct',
    },
    'a stack that is lossy first, of another series': {
      key: 'stack',
      configuration: {
        ...ProgressiveRetrieveImages.sequentialRetrieveStages,
        retrieveOptions: { default: {}, singleFast: {}, singleFinal: {} },
      },
      start: 5,
      arrived: [],
      options: {},
      source: 'pt',
    },
    'a stack that is lossy first, of its images': {
      key: 'stack',
      configuration: {
        ...ProgressiveRetrieveImages.sequentialRetrieveStages,
        retrieveOptions: { default: {}, singleFast: {}, singleFinal: {} },
      },
      start: 5,
      arrived: [],
      options: {},
      source: 'ct',
    },
  };

  test.each(Object.keys(stages) as Array<keyof typeof stages>)(
    'stays as it is when the final image arrives under it, on %s',
    async (name) => {
      const { key, configuration, start, arrived, options, source } =
        stages[name];
      const slices = Array.from({ length: COUNT }, (_, slice) => slice);
      const held = slices.filter((slice) => !arrived.includes(slice));

      utilities.imageRetrieveMetadataProvider.add(key, configuration);

      // The labels of a mask are bytes: an image of the same type could hide
      // in the buffer of the mask.
      const stack = addStack({ pixelType: Int16Array });
      const masked =
        source === 'ct' ? stack : addStack({ name: source, modality: 'PT' });
      const viewport = createPane();

      stack.hold(...held);
      await mount(viewport, { initialImageIdIndex: start, ...options });
      await shows(viewport, 'picture');
      addMask(masked);
      await shows(viewport, 'mask');

      const imageId = viewport.getCurrentImageId();
      const quality = () => cache.getImage(imageId)?.imageQualityStatus;
      const { FULL_RESOLUTION } = Enums.ImageQualityStatus;
      const errors: string[] = [];
      const onError = (event: ErrorEvent | PromiseRejectionEvent) =>
        errors.push(String('reason' in event ? event.reason : event.message));

      expect(quality()).toBeLessThan(FULL_RESOLUTION);
      window.addEventListener('error', onError);
      window.addEventListener('unhandledrejection', onError);
      try {
        const pictures = await picturesDuring(viewport, async () => {
          stack.release(...held);
          await expect.poll(quality).toBe(FULL_RESOLUTION);
          await wait(250);
        });

        expect(pictures).toEqual(['mask']);
        // A render of the segmentation finds the mask as it left it.
        segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
          'mask'
        );
        await wait(150);
        expect(look(viewport)).toBe('mask');
        viewport.scroll(2);
        await wait(150);
        expect(look(viewport)).toBe('mask');
        expect(errors).toEqual([]);
      } finally {
        window.removeEventListener('error', onError);
        window.removeEventListener('unhandledrejection', onError);
      }
    }
  );

  describe('while the image of a scroll is on its way', () => {
    async function scrollToHangingImage() {
      const stack = addStack();
      const viewport = createPane();

      await mount(viewport);
      const mask = addMask(stack);
      await shows(viewport, 'mask');
      stack.hold(5);
      const shown = viewport.setImageIdIndex(5);
      await wait(60);
      expect(look(viewport)).toBe('mask');

      return { stack, viewport, mask, shown };
    }

    test.each([
      [
        'hidden',
        (viewport: PlanarViewport) =>
          segmentation
            .get('mask')
            .display.forViewport(viewport)
            .setVisible(false),
      ],
      ['removed', () => segmentation.removeSegmentation('mask')],
    ])('leaves the picture before when it is %s', async (_name, act) => {
      const { stack, viewport, shown } = await scrollToHangingImage();
      const pictures = await picturesDuring(viewport, async () => {
        act(viewport);
        await wait(200);
      });

      expect(pictures.at(-1)).toBe('picture');
      expect(['mask', 'picture']).toEqual(expect.arrayContaining(pictures));
      expect(viewport.viewportStatus).toBe(ViewportStatus.LOADING);
      stack.release(5);
      await shown;
      await wait(100);
      expect(look(viewport)).toBe('picture');
    });
  });

  test('of another series changes in the same frame as the picture', async () => {
    addStack({ value: (slice) => 40 + 10 * slice });
    const other = addStack({ name: 'pt', modality: 'PT' });
    const viewport = createPane();

    await mount(viewport, { initialImageIdIndex: 4 });
    // The masked images are the even ones.
    addMask(
      other,
      Array.from({ length: COUNT / 2 }, (_, index) => index * 2)
    );
    const isMasked = () => {
      const [red, green] = colourAt(viewport);

      return red - green > 20;
    };
    await expect.poll(isMasked).toBe(true);

    const frames: string[] = [];
    let watching = true;
    const watch = () => {
      // Beside the mask the grey names the image.
      const image = Math.round((colourAt(viewport, 0.1, 0.1)[0] - 40) / 10);

      frames.push(`${image} ${isMasked() ? 'masked' : 'plain'}`);
      if (watching) requestAnimationFrame(watch);
    };

    watch();
    for (let step = 0; step < 5; step++) {
      viewport.scroll(1);
      await wait(60);
    }
    watching = false;

    expect([...new Set(frames)]).toEqual([
      '4 masked',
      '5 plain',
      '6 masked',
      '7 plain',
      '8 masked',
      '9 plain',
    ]);
  });

  test('of another series stays with the image that is drawn when the next one fails', async () => {
    const stack = addStack();
    const other = addStack({ name: 'pt', modality: 'PT', size: 16 });
    const viewport = createPane();

    await mount(viewport, { initialImageIdIndex: 4 });
    addMask(other, [4]);
    await shows(viewport, 'mask');

    stack.hold(9);
    const pictures = await picturesDuring(viewport, async () => {
      const shown = viewport.setImageIdIndex(9);
      viewport.render();
      await wait(60);
      stack.fail(9);
      await shown;
      // Neither a draw nor a render of the segmentation takes the next plane.
      viewport.render();
      segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
        'mask'
      );
      await wait(150);
    });

    expect(viewport.viewportStatus).toBe(ViewportStatus.LOAD_FAILED);
    expect(viewport.getCurrentImageId()).toBe(stack.imageIds[4]);
    expect(pictures).toEqual(['mask']);

    await viewport.setImageIdIndex(9);
    await wait(100);
    expect(look(viewport)).toBe('picture');
  });

  // The WebGL canvas keeps its last frame until the next one.
  test.runIf(renderBackend === 'cpu')(
    'does not keep the picture of a pane whose display sets are all removed',
    async () => {
      const stack = addStack();
      const viewport = createPane();

      await mount(viewport);
      addMask(stack);
      await shows(viewport, 'mask');

      // Without a display set `getCanvas` gives the WebGL canvas.
      const canvas = viewport.getCanvas();

      segmentation.removeSegmentation('mask');
      viewport.removeDisplaySet('ct');
      await wait(60);

      expect(viewport.viewportStatus).toBe(ViewportStatus.NO_DATA);
      expect(nameOf(colourAt(viewport, 0.32, 0.32, canvas))).toBe('empty');
    }
  );

  test('leaves the picture before when it is removed while another series mounts', async () => {
    const stack = addStack();
    const next = addStack({ name: 'next', value: () => 200 });
    const viewport = createPane();

    await mount(viewport);
    addMask(stack);
    await shows(viewport, 'mask');
    next.hold(0);

    const mounted = mount(viewport, {}, 'next');
    await wait(60);
    const pictures = await picturesDuring(viewport, async () => {
      segmentation.removeSegmentation('mask');
      await wait(200);
    });

    expect(pictures).not.toContain('empty');
    next.release(0);
    await mounted;
    await shows(viewport, '200,200,200');
  });
});
