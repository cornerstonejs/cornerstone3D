import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  imageLoader,
  init as coreInit,
  RenderingEngine,
  utilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  context,
  destroy,
  Enums as ToolEnums,
  init,
  LengthTool,
  ProbeTool,
  RectangleROITool,
  segmentation,
  ToolGroupManager,
} from '@cornerstonejs/tools';
import {
  greyAt,
  registerHeldImageStack,
  type HeldImageStack,
  type HeldStackOptions,
} from './harness';
import { wait } from './harness/wait';

// What a stack shows while the image of a scroll is on its way: the image
// before, which answers to the user at once, and which every query of the
// viewport describes. The index that was asked for is told apart from it.

const { Events, OrientationAxis, ViewportStatus, ViewportType } = Enums;
const SIZE = 256;

let stacks: HeldImageStack[] = [];
let engine: RenderingEngine | undefined;
let elements: HTMLDivElement[] = [];

afterEach(() => {
  annotation.state.removeAllAnnotations();
  segmentation.removeAllSegmentations();
  ToolGroupManager.destroy();
  engine?.destroy();
  engine = undefined;
  cache.purgeCache();
  stacks.forEach((stack) => stack.unregister());
  stacks = [];
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  elements.forEach((element) => element.remove());
  elements = [];
  destroy();
});

beforeEach(() => {
  coreInit();
  init();
});

function addStack(options?: HeldStackOptions) {
  const stack = registerHeldImageStack(options);

  stacks.push(stack);
  displaySetRegistry.add(options?.name ?? 'held', {
    imageIds: stack.imageIds,
  });

  return stack;
}

function createPane(viewportId = 'pane') {
  engine ??= new RenderingEngine('engine');

  const element = document.createElement('div');

  element.style.width = element.style.height = `${SIZE}px`;
  document.body.appendChild(element);
  elements.push(element);
  engine.enableElement({ viewportId, type: ViewportType.PLANAR, element });

  return engine.getViewport<PlanarViewport>(viewportId);
}

/** Counts the draws of a viewport from now on. */
function countDraws(viewport: PlanarViewport) {
  const count = { draws: 0 };

  viewport.element.addEventListener(Events.IMAGE_RENDERED, () => {
    count.draws++;
  });

  return count;
}

const normalOf = (viewport: PlanarViewport) =>
  Array.from(
    viewport.getResolvedView().toICamera().viewPlaneNormal,
    (value) => Math.round(value) + 0
  );

/** The picture of `value`: the window 0 to 255 shows it as it is. */
const near = (value: number) => [value - 2, value + 2] as const;
function expectGrey(grey: number, value: number) {
  const [low, high] = near(value);

  expect(grey).toBeGreaterThanOrEqual(low);
  expect(grey).toBeLessThanOrEqual(high);
}

describe.each(['gpu', 'cpu'] as const)('A stack on the %s', (renderBackend) => {
  async function mount(
    viewport: PlanarViewport,
    options: Record<string, unknown> = {},
    displaySetId = 'held'
  ) {
    await viewport.setDisplaySets({
      displaySetId,
      options: { renderBackend, ...options },
    });
    await wait(150);
  }

  /** Mounts image 0, dark on the left and light on the right, and asks for image 1, which hangs. */
  async function scrollToHangingImage() {
    const stack = addStack({
      value: (slice, column) => (column < 16 ? 50 : 180) + slice * 5,
    });
    const viewport = createPane();

    await mount(viewport);
    // The picture at rest of a linear image is drawn a little later.
    await wait(400);
    stack.hold(1);

    const shown = viewport.setImageIdIndex(1);

    return { stack, viewport, shown, count: countDraws(viewport) };
  }

  test('keeps the plane that it was turned to when the image of a scroll arrives after the turn', async () => {
    const stack = addStack();
    const viewport = createPane();

    await mount(viewport);
    stack.hold(5);
    void viewport.setImageIdIndex(5);
    await wait(30);

    // The turn needs every image of the volume but the late one.
    viewport.setOrientation(OrientationAxis.SAGITTAL);
    await wait(500);
    expect(normalOf(viewport)).toEqual([1, 0, 0]);

    stack.release(5);
    await wait(500);

    // The 10 slices of 1 mm lie across a picture of 32 mm, slice 9 on top.
    const look = () => [0.38, 0.62].map((y) => greyAt(viewport, 0.5, y));
    const [top, bottom] = look();

    expect(normalOf(viewport)).toEqual([1, 0, 0]);
    expect(top - bottom).toBeGreaterThan(100);
    // The centre of 32 columns is column 15.5: the turn went to a column.
    const [column] = viewport.getResolvedView().toICamera().focalPoint;
    expect(Math.abs(column - Math.round(column))).toBeLessThan(1e-6);

    viewport.render();
    await wait(150);
    expect(look()).toEqual([top, bottom]);
  });

  test('keeps the image of a new mount of the same display set when an image of the mount before arrives', async () => {
    const stack = addStack();
    const viewport = createPane();

    await mount(viewport);
    stack.hold(7);
    void viewport.setImageIdIndex(7);
    await mount(viewport, { initialImageIdIndex: 2 });
    expectGrey(greyAt(viewport), 60);

    const events: number[] = [];
    viewport.element.addEventListener(Events.NEW_IMAGE, ((
      event: Types.EventTypes.NewImageEvent
    ) => events.push(event.detail.sliceIndex)) as EventListener);
    stack.release(7);
    await wait(200);

    expect(events).toEqual([]);
    expect(viewport.getCurrentImageIdIndex()).toBe(2);
    expect(viewport.getCurrentImageId()).toBe(stack.imageIds[2]);
    expectGrey(greyAt(viewport), 60);
  });

  test('draws nothing for the scroll itself, and the image once when it comes', async () => {
    const { stack, viewport, shown, count } = await scrollToHangingImage();

    await wait(200);
    expect(count.draws).toBe(0);
    expect(viewport.viewportStatus).toBe(ViewportStatus.LOADING);

    stack.release(1);
    await shown;
    // Not longer: a CPU pane draws once more 0.1 s after its view rests.
    await expect.poll(() => count.draws, { interval: 5 }).toBe(1);
    await new Promise(requestAnimationFrame);

    expect(count.draws).toBe(1);
    expect(viewport.viewportStatus).toBe(ViewportStatus.RENDERED);
    expectGrey(greyAt(viewport, 0.25), 55);
  });

  test('asks in a fast scroll for the first two images and the last one, and draws no image between', async () => {
    const last = 30;
    const asked: number[] = [];
    // A link that brings an image 100 ms after it was asked for.
    const stack = addStack({
      sliceCount: 40,
      value: (slice) => {
        if (asked.at(-1) !== slice) {
          asked.push(slice);
          setTimeout(() => stack.release(slice), 100);
        }

        return 5 * (slice + 1);
      },
    });
    const viewport = createPane();
    const greys = new Set<number>();

    await mount(viewport);
    // The picture at rest of a linear image is drawn a little later.
    await wait(400);
    stack.hold(...stack.imageIds.keys());
    asked.length = 0;
    viewport.element.addEventListener(Events.IMAGE_RENDERED, () =>
      greys.add(greyAt(viewport))
    );

    const answers = Array.from({ length: last }, () => viewport.scroll(1));

    await answers.at(-1);
    await expect.poll(() => greys.size).toBe(1);

    expect(asked).toEqual([1, 2, last]);
    expectGrey([...greys][0], 5 * (last + 1));
    expect(viewport.viewportStatus).toBe(ViewportStatus.RENDERED);
    // An image that passed by did not load. Its request ends all the same.
    expect(await Promise.all(answers)).toEqual(
      stack.imageIds.slice(1, last + 1)
    );
    expect(cache.isLoaded(stack.imageIds[3])).toBe(false);
  });

  test('shows a flip, a pan, a zoom, a window and a resize on the image before at once', async () => {
    const { stack, viewport, shown, count } = await scrollToHangingImage();
    const drawn = async () => {
      await wait(100);
      const { draws } = count;
      count.draws = 0;
      expect(viewport.viewportStatus).toBe(ViewportStatus.LOADING);

      return draws;
    };

    viewport.setViewState({ flipHorizontal: true });
    expect(await drawn()).toBeGreaterThan(0);
    expectGrey(greyAt(viewport, 0.25), 180);
    viewport.setViewState({ flipHorizontal: false });
    await drawn();

    viewport.setPan([64, 0]);
    expect(await drawn()).toBeGreaterThan(0);
    expectGrey(greyAt(viewport, 0.6), 50);
    viewport.setPan([0, 0]);
    await drawn();

    viewport.setZoom(4, [0, SIZE / 2]);
    expect(await drawn()).toBeGreaterThan(0);
    expectGrey(greyAt(viewport, 0.9), 50);
    viewport.resetViewState();
    await drawn();

    viewport.setDisplaySetAppearance({ voiRange: { lower: 50, upper: 180 } });
    expect(await drawn()).toBeGreaterThan(0);
    expectGrey(greyAt(viewport, 0.25), 0);
    expectGrey(greyAt(viewport, 0.75), 255);

    viewport.element.style.width = viewport.element.style.height = '320px';
    engine.resize(true, true);
    expect(await drawn()).toBeGreaterThan(0);
    expect(viewport.getCanvas().width).toBe(320);
    expectGrey(greyAt(viewport, 0.25), 0);
    expectGrey(greyAt(viewport, 0.75), 255);

    stack.release(1);
    await shown;
    await wait(100);
    expect(viewport.viewportStatus).toBe(ViewportStatus.RENDERED);
    expect(viewport.getCurrentImageId()).toBe(stack.imageIds[1]);
  });

  test('refuses a new drawing while the image loads and after its load failed', async () => {
    const { stack, viewport, shown } = await scrollToHangingImage();

    addTool(LengthTool);
    const group = ToolGroupManager.createToolGroup('group');
    group.addTool(LengthTool.toolName);
    group.addViewport(viewport.id, engine.id);

    const pane = context.forViewport(viewport);
    const refused = { allowed: false, reason: 'imageUnavailable' };

    viewport.setPan([10, 0]);
    await wait(100);
    expect(pane.check('create')).toEqual(refused);

    stack.fail(1);
    await shown;
    await wait(100);
    expect(viewport.viewportStatus).toBe(ViewportStatus.LOAD_FAILED);
    expect(viewport.getCurrentImageIdIndex()).toBe(1);
    expect(viewport.getCurrentImageId()).toBe(stack.imageIds[0]);
    expectGrey(greyAt(viewport, 0.25), 50);

    viewport.setViewState({ flipHorizontal: true });
    await wait(100);
    expectGrey(greyAt(viewport, 0.25), 180);
    expect(pane.check('create')).toEqual(refused);

    await viewport.setImageIdIndex(1);
    await wait(100);
    expect(viewport.getCurrentImageId()).toBe(stack.imageIds[1]);
    expect(pane.check('create').allowed).toBe(true);
  });

  test('describes the image that is drawn, and keeps the index that was asked for', async () => {
    const { stack, viewport, shown } = await scrollToHangingImage();
    const [first, second] = stack.imageIds;
    const isViewable = (referencedImageId: string) =>
      viewport.isReferenceViewable({ referencedImageId });

    expect(viewport.getCurrentImageIdIndex()).toBe(1);
    expect(viewport.getSliceIndex()).toBe(1);
    expect(viewport.getCurrentImageId()).toBe(first);
    expect(viewport.getCurrentImageId({ sliceIndex: 1 })).toBe(second);
    expect(viewport.getViewReferenceId()).toBe(`imageId:${first}`);
    expect(viewport.getViewReference()).toMatchObject({
      referencedImageId: first,
      sliceIndex: 0,
    });
    expect([first, second].map(isViewable)).toEqual([true, false]);

    stack.release(1);
    await shown;

    expect(viewport.getCurrentImageId()).toBe(second);
    expect(viewport.getViewReferenceId()).toBe(`imageId:${second}`);
    expect([first, second].map(isViewable)).toEqual([false, true]);
  });

  test.each([
    ['at one position, as a cine', () => 0],
    ['without a position', () => undefined],
  ])(
    'measures each ROI of a list on its own image, on images %s',
    async (_name, position) => {
      const stack = addStack({ position });
      const viewport = createPane();

      addTool(RectangleROITool);
      const group = ToolGroupManager.createToolGroup('group');
      group.addTool(RectangleROITool.toolName);
      group.addViewport(viewport.id, engine.id);
      group.setToolEnabled(RectangleROITool.toolName);
      await mount(viewport);

      const rois = [2, 5, 8].map((slice) => {
        const reference = viewport.getViewReference({ sliceIndex: slice });
        const roi = {
          annotationUID: `roi-${slice}`,
          invalidated: true,
          highlighted: false,
          metadata: { ...reference, toolName: RectangleROITool.toolName },
          data: {
            label: '',
            cachedStats: {},
            handles: {
              points: [
                [8, 8, 0],
                [20, 8, 0],
                [8, 20, 0],
                [20, 20, 0],
              ] as Types.Point3[],
              activeHandleIndex: null,
              textBox: { hasMoved: false },
            },
          },
        };

        annotation.state.addAnnotation(roi as never, viewport.element);

        return { roi, slice };
      });

      for (const { roi, slice } of rois) {
        stack.hold(slice);
        const shown = viewport.setImageIdIndex(slice);

        // The user moves on: the pane renders while the image is on its way.
        await wait(30);
        viewport.render();
        await wait(60);
        expect(Object.keys(roi.data.cachedStats)).toEqual([]);

        stack.release(slice);
        await shown;
        await expect
          .poll(() => Object.keys(roi.data.cachedStats))
          .toHaveLength(1);

        const [stats] = Object.values(roi.data.cachedStats) as Array<{
          mean: number;
        }>;
        expect(stats.mean).toBe(20 * (slice + 1));
      }
    }
  );

  test.each([
    ['its image', (imageId: string) => ({ referencedImageId: imageId })],
    [
      'a point, for which it mounts with image 0 first',
      () => ({
        FrameOfReferenceUID: 'held-frame',
        cameraFocalPoint: [16, 16, 6] as Types.Point3,
      }),
    ],
  ])(
    'opens on the image of an initial view reference by %s, and shows no other image before it',
    async (_name, reference) => {
      const stack = addStack();
      const viewport = createPane();
      const greys: number[] = [];

      viewport.element.addEventListener(Events.IMAGE_RENDERED, () =>
        greys.push(greyAt(viewport))
      );
      stack.hold(6);
      const mounted = mount(viewport, {
        initialViewReference: reference(stack.imageIds[6]),
      });
      await wait(100);
      viewport.render();
      engine.render();
      await wait(100);
      stack.release(6);
      await mounted;
      await wait(200);

      // The empty pane, then image 6: never image 0, with which a stack mounts.
      expectGrey(greys.at(-1), 140);
      greys.filter((grey) => grey > 0).forEach((grey) => expectGrey(grey, 140));
    }
  );

  test('changes the images of a layer together with those of the source', async () => {
    // Without positions neither series forms a volume, so both draw images.
    const position = () => undefined;
    const stack = addStack({ name: 'ct', position, value: () => 40 });
    const layer = addStack({ name: 'pt', position, modality: 'PT' });
    const viewport = createPane();

    await viewport.setDisplaySets(
      { displaySetId: 'ct', options: { renderBackend } },
      {
        displaySetId: 'pt',
        options: {
          role: 'overlay',
          renderBackend,
          appearance: { opacity: 1, voiRange: { lower: 0, upper: 255 } },
        },
      }
    );
    await wait(300);
    const before = greyAt(viewport);
    expectGrey(before, 20);

    stack.hold(4);
    let shown = viewport.setImageIdIndex(4);
    viewport.setPan([5, 0]);
    await wait(200);
    expect(greyAt(viewport)).toBe(before);

    // After a failed load the source stays, and so does the layer.
    stack.fail(4);
    await shown;
    viewport.setPan([10, 0]);
    await wait(200);
    expect(greyAt(viewport)).toBe(before);

    // A better stage of its image can come while the layer waits.
    stack.hold(4);
    shown = viewport.setImageIdIndex(4);
    await wait(100);
    const layerImageId = layer.imageIds[4];
    const first = cache.getImage(layerImageId);
    const better = {
      ...first,
      voxelManager: utilities.VoxelManager.createImageVoxelManager({
        height: first.height,
        width: first.width,
        numberOfComponents: 1,
        scalarData: new Uint8Array(first.width * first.height).fill(180),
      }),
    } as Types.IImage;
    cache.removeImageLoadObject(layerImageId, { force: true });
    cache.putImageSync(layerImageId, better);

    stack.release(4);
    await shown;
    await wait(200);
    expectGrey(greyAt(viewport), 180);
  });

  test('gives a probe the number of the image that it was read from', async () => {
    const stack = addStack({ position: () => 0 });
    const viewport = createPane();

    addTool(ProbeTool);
    const group = ToolGroupManager.createToolGroup('group');
    group.addTool(ProbeTool.toolName);
    group.addViewport(viewport.id, engine.id);
    group.setToolEnabled(ProbeTool.toolName);
    await mount(viewport, { initialImageIdIndex: 2 });

    stack.hold(5);
    const shown = viewport.setImageIdIndex(5);
    const probe = {
      annotationUID: 'probe',
      invalidated: true,
      highlighted: false,
      metadata: {
        ...viewport.getViewReference(),
        toolName: ProbeTool.toolName,
      },
      data: {
        label: '',
        cachedStats: {},
        handles: { points: [[8, 8, 0]] as Types.Point3[] },
      },
    };
    annotation.state.addAnnotation(probe as never, viewport.element);
    viewport.render();
    await wait(150);

    const [stats] = Object.values(probe.data.cachedStats) as Array<{
      index: number[];
      value: number;
    }>;
    expect([stats.index[2], stats.value]).toEqual([2, 60]);

    stack.release(5);
    await shown;
  });

  test.each([
    ['1 mm apart', (slice: number) => slice],
    ['at one position', () => 0],
  ])(
    'never shows the mask of one image over another, on images %s',
    async (_name, position) => {
      // The picture names its image by its grey, and its mask by the side.
      const stack = addStack({ position, value: (slice) => 40 + 20 * slice });
      const viewport = createPane();

      await mount(viewport, {
        appearance: { voiRange: { lower: 0, upper: 255 } },
      });

      const masks = imageLoader.createAndCacheDerivedLabelmapImages(
        stack.imageIds
      );
      masks.forEach(({ voxelManager }, slice) =>
        voxelManager
          .getScalarData()
          .forEach((_value: number, index: number) => {
            if (index % 32 < 16 === (slice % 2 === 0)) {
              voxelManager.setAtIndex(index, 1);
            }
          })
      );
      segmentation.addSegmentations([
        {
          segmentationId: 'mask',
          representation: {
            type: ToolEnums.SegmentationRepresentations.Labelmap,
            data: { imageIds: masks.map(({ imageId }) => imageId) },
          },
        },
      ] as never);
      await wait(500);

      const look = () => {
        const canvas = viewport.getCanvas();
        const copy = document.createElement('canvas');
        copy.width = canvas.width;
        copy.height = canvas.height;
        const context2d = copy.getContext('2d');
        context2d.drawImage(canvas, 0, 0);
        const [left, right] = [0.25, 0.75].map((x) => {
          const [red, green, blue] = context2d.getImageData(
            Math.floor(canvas.width * x),
            Math.floor(canvas.height / 2),
            1,
            1
          ).data;

          return Math.max(red, green, blue) - Math.min(red, green, blue) > 12
            ? 'mask'
            : Math.round((red - 40) / 20);
        });
        const image = left === 'mask' ? right : left;
        const side = left === 'mask' ? 0 : right === 'mask' ? 1 : 'none';

        return side === Number(image) % 2
          ? `image ${image}`
          : `image ${image} with the mask on side ${side}`;
      };
      // Every frame that the browser shows, and every one that is announced.
      let pictures: string[] = [];
      let watching = true;
      const watch = () => {
        pictures.push(look());
        if (watching) requestAnimationFrame(watch);
      };
      const picturesOf = async (act: () => Promise<unknown>) => {
        pictures = [];
        await act();
        await wait(250);

        return [...new Set(pictures)];
      };
      viewport.element.addEventListener(Events.IMAGE_RENDERED, () =>
        pictures.push(look())
      );

      expect(look()).toBe('image 0');
      requestAnimationFrame(watch);

      try {
        for (const [from, to] of [
          [0, 1],
          [1, 2],
          [2, 5],
        ]) {
          expect(await picturesOf(() => viewport.setImageIdIndex(to))).toEqual(
            expect.arrayContaining([`image ${to}`])
          );
          expect(
            pictures.filter(
              (picture) => ![`image ${from}`, `image ${to}`].includes(picture)
            )
          ).toEqual([]);
        }

        stack.hold(8);
        expect(
          await picturesOf(async () => {
            const shown = viewport.setImageIdIndex(8);
            await wait(60);
            viewport.setPan([2, 0]);
            await wait(60);
            stack.release(8);
            await shown;
          })
        ).toEqual(['image 5', 'image 8']);

        stack.hold(9);
        expect(
          await picturesOf(async () => {
            const shown = viewport.setImageIdIndex(9);
            await wait(60);
            stack.fail(9);
            await shown;
            viewport.setPan([4, 0]);
          })
        ).toEqual(['image 8']);
      } finally {
        watching = false;
      }
    }
  );
});
