import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  imageLoader,
  init as coreInit,
  RenderingEngine,
  setRenderBackend,
  utilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  context,
  destroy,
  Enums as ToolEnums,
  init,
  segmentation,
} from '@cornerstonejs/tools';
import { createStudy } from '../../packages/tools/examples/viewportDisplay/createStudy';
import { registerHeldImageStack, type HeldImageStack } from './harness';
import { wait } from './harness/wait';

// Every draw of a pane shows the mask of its own picture. The grey of a point
// names the plane of the picture and the red beside it the plane of the mask,
// and each draw is read, not only the last one: a mask that follows a frame
// later looks right as soon as the pane rests.

const { BlendModes, OrientationAxis, ViewportType } = Enums;
const { Labelmap } = ToolEnums.SegmentationRepresentations;
const COUNT = 32;
const STEP = 7;
const PANE = 128;

let stacks: HeldImageStack[] = [];
let study: ReturnType<typeof createStudy> | undefined;
let engine: RenderingEngine | undefined;
let element: HTMLDivElement | undefined;
let maskImages: Types.IImage[] = [];

beforeEach(() => {
  coreInit();
  init();
});

afterEach(() => {
  vi.restoreAllMocks();
  segmentation.removeAllSegmentations();
  engine?.destroy();
  engine = undefined;
  study?.dispose();
  study = undefined;
  cache.purgeCache();
  stacks.forEach((stack) => stack.unregister());
  stacks = [];
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  element?.remove();
  destroy();
});

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
const frames = async (count: number) => {
  for (let i = 0; i < count; i++) await frame();
};

type Position = (x: number, z: number) => number;

/** A view that turns about the y axis, from the axial one at 0 degrees. */
function turnedBy(degrees: number) {
  const angle = (degrees * Math.PI) / 180;

  return {
    viewPlaneNormal: [Math.sin(angle), 0, -Math.cos(angle)] as Types.Point3,
    viewUp: [0, -1, 0] as Types.Point3,
  };
}

/** The voxels get a value that names their place, the mask the same label. */
function addSeries(name: string, at: Position, first = 0, count = COUNT) {
  const stack = registerHeldImageStack({
    name,
    modality: name === 'ct' ? 'CT' : 'PT',
    sliceCount: count,
    size: COUNT,
    position: (slice) => first + slice,
    value: (slice, x) => Math.round(at(x, first + slice)) * STEP,
  });

  stacks.push(stack);
  displaySetRegistry.add(name, { imageIds: stack.imageIds });

  return stack;
}

function openPane() {
  engine = new RenderingEngine('engine');
  element = document.createElement('div');
  element.style.width = element.style.height = `${PANE}px`;
  document.body.appendChild(element);
  engine.enableElement({
    viewportId: 'pane',
    type: ViewportType.PLANAR,
    element,
  });

  const viewport = engine.getViewport<PlanarViewport>('pane');

  context.forViewport(viewport).setDefaultStyle('Labelmap', {
    renderOutline: false,
    renderFill: true,
    fillAlpha: 1,
  });

  return viewport;
}

function addMask(images: Types.IImage[], referencedImageIds: string[]) {
  maskImages = images;
  segmentation.addSegmentations([
    {
      segmentationId: 'mask',
      segments: Object.fromEntries(
        Array.from({ length: COUNT }, (_, label) => [
          label + 1,
          { color: [label * STEP, 0, 255] },
        ])
      ),
      representation: {
        type: Labelmap,
        data: {
          imageIds: images.map(({ imageId }) => imageId),
          referencedImageIds,
        },
      },
    },
  ] as never);

  return segmentation.get('mask');
}

/** A mask over the lower half of every image, with the place as its label. */
function maskSeries({ imageIds }: HeldImageStack, at: Position, first = 0) {
  const images = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);

  images.forEach(({ voxelManager }, slice) => {
    for (let index = (COUNT * COUNT) / 2; index < COUNT * COUNT; index++) {
      voxelManager.setAtIndex(
        index,
        Math.round(at(index % COUNT, first + slice)) + 1
      );
    }
  });

  return addMask(images, imageIds);
}

const isMask = ([, green, blue]: ArrayLike<number>) =>
  blue === 255 && green === 0;

/**
 * The place that the picture shows at some columns of the pane, and the one
 * that the mask below it shows there: 'none' without a mask, nothing at all for
 * a column without a picture.
 */
function read(viewport: PlanarViewport) {
  const canvas = viewport.getCanvas();
  const copy = document.createElement('canvas');

  copy.width = canvas.width;
  copy.height = canvas.height;

  const context2d = copy.getContext('2d');

  context2d.drawImage(canvas, 0, 0);

  return [0.1, 0.3, 0.5, 0.7, 0.9].flatMap((u) => {
    // The mask can lie above or below the middle, by the view up.
    const cells = [0.15, 0.35, 0.65, 0.85].map(
      (v) =>
        context2d.getImageData(
          Math.floor(u * copy.width),
          Math.floor(v * copy.height),
          1,
          1
        ).data
    );
    const picture = cells.find((cell) => !isMask(cell) && cell[0] > 0);
    const mask = cells.find(isMask);

    return picture
      ? [
          {
            picture: picture[0] / STEP,
            mask: mask ? mask[0] / STEP : 'none',
          },
        ]
      : [];
  });
}

type Look = ReturnType<typeof read>;

/** Whether the mask is there, at the place of the picture. */
const matches = (look: Look) =>
  look.length > 0 &&
  look.every(
    ({ picture, mask }) =>
      typeof mask === 'number' && Math.abs(picture - mask) <= 1
  );
const hasNoMask = (look: Look) =>
  look.length > 0 && look.every(({ mask }) => mask === 'none');
const showsPictureOf = (look: Look, other: Look) =>
  look.every(({ picture }, i) => Math.abs(picture - other[i].picture) < 0.5);

/** Reads every draw of the pane from now on. */
function recordDraws(viewport: PlanarViewport) {
  const looks: Look[] = [];

  viewport.element.addEventListener(Enums.Events.IMAGE_RENDERED, () =>
    looks.push(read(viewport))
  );

  return { take: () => looks.splice(0) };
}

/** Counts how often a labelmap is cut at a plane. */
function countCuts() {
  const { VoxelManager } = utilities;
  const maskVoxels = cache
    .getVolumes()
    .filter(({ volumeId }) => volumeId.startsWith('labelmap-geometry:'))
    .map(({ voxelManager }) => voxelManager);
  const forRender = vi.spyOn(VoxelManager, 'forRender');

  expect(maskVoxels).toHaveLength(1);

  return {
    take: () => {
      const count = forRender.mock.calls.filter(([voxels]) =>
        maskVoxels.includes(voxels as never)
      ).length;

      forRender.mockClear();

      return count;
    },
  };
}

const alongZ: Position = (_x, z) => z;
const alongX: Position = (x) => x;
const alongBoth: Position = (x, z) => (x + z) / 2;
const steep: Position = (x, z) => (x + 2 * z) / 3;

describe.each(['gpu', 'cpu'] as const)(
  'Every draw shows the mask of its picture, on the %s',
  (renderBackend) => {
    const mount = (
      viewport: PlanarViewport,
      options: Record<string, unknown>,
      displaySetId = 'ct'
    ) =>
      viewport.setDisplaySets({
        displaySetId,
        options: {
          renderBackend,
          ...options,
          appearance: {
            voiRange: { lower: 0, upper: 255 },
            ...(options.appearance as object),
          },
        },
      });

    const settled = (viewport: PlanarViewport) =>
      expect
        .poll(() => matches(read(viewport)), { interval: 20, timeout: 3000 })
        .toBe(true);

    async function openVolume(
      orientation: unknown,
      at: Position
    ): Promise<PlanarViewport> {
      const stack = addSeries('ct', at);
      const viewport = openPane();

      await mount(viewport, { orientation });
      maskSeries(stack, at);
      await settled(viewport);
      await wait(150);

      return viewport;
    }

    test('of a stack that scrolls while another series takes its place', async () => {
      const ct = addSeries('ct', alongZ);
      addSeries('pt', alongZ);
      const viewport = openPane();

      await mount(viewport, { initialImageIdIndex: 10 });
      maskSeries(ct, alongZ);
      await settled(viewport);
      const draws = recordDraws(viewport);

      for (const [scrolledTo, opensOn, name] of [
        [18, 5, 'pt'],
        [25, 12, 'ct'],
        [4, 20, 'pt'],
        [28, 9, 'ct'],
      ] as const) {
        const mounted = mount(viewport, { initialImageIdIndex: opensOn }, name);

        // The old stack still shows this image, and asks for its mask.
        void viewport.setImageIdIndex(scrolledTo);
        await mounted;
        await settled(viewport);
        await wait(100);
        expect(read(viewport)[0].picture).toBe(opensOn);
      }

      const wrong = draws
        .take()
        .filter((look) => !matches(look) && !hasNoMask(look));

      expect(wrong).toEqual([]);
    });

    describe.each([
      ['axial', OrientationAxis.AXIAL, alongZ],
      ['sagittal', turnedBy(90), alongX],
      ['oblique', turnedBy(45), alongBoth],
    ] as const)('of an %s volume pane', (_name, orientation, at) => {
      test('that scrolls, also when a draw was asked for before', async () => {
        const viewport = await openVolume(orientation, at);
        const draws = recordDraws(viewport);
        const cuts = countCuts();
        const scroll = async (deltas: number[], drawBefore: boolean) => {
          await frame();
          if (drawBefore) viewport.render();
          deltas.forEach((delta) => viewport.scroll(delta));
          await frames(4);

          const looks = draws.take();

          expect(looks.length).toBeGreaterThan(0);
          looks.forEach((look) => expect(look).toSatisfy(matches));

          return looks.at(-1);
        };

        for (const drawBefore of [true, false]) {
          const [before] = await scroll([3], drawBefore);
          const [after] = await scroll([-3], drawBefore);

          // The test tells the two planes apart.
          expect(Math.abs(before.picture - after.picture)).toBeGreaterThan(1);
          if (renderBackend === 'gpu') expect(cuts.take()).toBe(2);
        }

        // Several scrolls before one draw take one cut.
        await scroll([1, 1, 1, 1], true);
        if (renderBackend === 'gpu') expect(cuts.take()).toBe(1);
      });
    });

    test('of an oblique pane that pans, zooms and turns', async () => {
      const viewport = await openVolume(turnedBy(45), steep);
      const draws = recordDraws(viewport);
      const cuts = countCuts();
      const change = async (act: () => void, drawBefore: boolean) => {
        await frame();
        if (drawBefore) viewport.render();
        act();
        await frames(4);
        draws.take().forEach((look) => expect(look).toSatisfy(matches));
        if (renderBackend === 'gpu') expect(cuts.take()).toBe(1);
      };

      for (const drawBefore of [true, false]) {
        await change(() => viewport.setZoom(3), drawBefore);
        // A cut covers the pane, so a pan brings in a part without one.
        await change(() => viewport.setPan([40, 0]), drawBefore);
        await change(() => viewport.setPan([-40, 0]), drawBefore);
        await change(() => viewport.setZoom(1), drawBefore);
        for (const degrees of [60, 90, 20, 45]) {
          await change(
            () => viewport.setViewState({ orientation: turnedBy(degrees) }),
            drawBefore
          );
        }
      }
    });

    test.each(['volume', 'stack'])(
      'that enters and leaves the images of the mask, on a %s',
      async (kind) => {
        addSeries('ct', steep);
        const other = addSeries('pt', steep, 13, 5);
        const viewport = openPane();

        await mount(
          viewport,
          kind === 'volume'
            ? { orientation: OrientationAxis.AXIAL }
            : { initialImageIdIndex: 15 }
        );
        maskSeries(other, steep, 13);
        await settled(viewport);
        await wait(150);

        const draws = recordDraws(viewport);
        let changes = 0;
        let before = { look: read(viewport), isRight: matches };

        viewport.element.addEventListener(
          Enums.Events.DISPLAY_SETS_CHANGED,
          () => changes++
        );
        for (const drawBefore of [true, false]) {
          for (const delta of [2, 2, -2, -2, -2, -2, 2, 2]) {
            await frame();
            if (drawBefore) viewport.render();
            viewport.scroll(delta);
            await frames(4);

            const looks = draws.take();
            const { focalPoint } = viewport.getResolvedView().toICamera();
            const isMasked = focalPoint[2] > 12.5 && focalPoint[2] < 17.5;
            const isRight = isMasked ? matches : hasNoMask;
            // The CPU can draw the plane before the scroll some more times: for
            // the render before it, and once the view has come to rest.
            const first = looks.findIndex(
              (look) => !showsPictureOf(look, before.look)
            );

            expect(first).toBeGreaterThanOrEqual(0);
            looks.forEach((look, index) =>
              expect(look).toSatisfy(index < first ? before.isRight : isRight)
            );
            before = { look: looks.at(-1), isRight };
          }
        }
        // The layer stays, and shows nothing beside its images.
        expect(changes).toBe(0);
      }
    );

    test('that opens beside the images of the mask', async () => {
      addSeries('ct', steep);
      const other = addSeries('pt', steep, 13, 5);
      const viewport = openPane();

      await mount(viewport, { initialImageIdIndex: 2 });
      maskSeries(other, steep, 13);
      await wait(200);
      expect(read(viewport)).toSatisfy(hasNoMask);

      const draws = recordDraws(viewport);

      await viewport.setImageIdIndex(15);
      await frames(4);
      draws.take().forEach((look) => expect(look).toSatisfy(matches));
    });

    test('that comes back to an image of its stack that has a mask', async () => {
      const { imageIds } = addSeries('ct', alongZ);
      const viewport = openPane();

      await mount(viewport, { initialImageIdIndex: 4 });

      // Only the even images have one.
      const masked = imageIds.filter((_, slice) => slice % 2 === 0);
      const images = imageLoader.createAndCacheDerivedLabelmapImages(masked);

      images.forEach(({ voxelManager }, index) => {
        for (let i = (COUNT * COUNT) / 2; i < COUNT * COUNT; i++) {
          voxelManager.setAtIndex(i, 2 * index + 1);
        }
      });
      addMask(images, masked);
      await settled(viewport);
      await wait(150);

      // What the screen showed for the frame before. The CPU draws more than
      // once in a frame. This runs before all that a scroll asks a frame for.
      const painted: Look[] = [];
      let watching = true;
      const watch = () => {
        painted.push(read(viewport));
        if (watching) requestAnimationFrame(watch);
      };

      requestAnimationFrame(watch);
      for (let slice = 5; slice < 11; slice++) {
        await frame();
        painted.length = 0;
        viewport.scroll(1);
        await frames(4);
        expect(painted.length).toBeGreaterThan(2);
        expect(Math.round(painted.at(-1)[0].picture)).toBe(slice);
        // The GPU shows the image before until its next frame.
        painted.forEach((look) =>
          expect(look).toSatisfy(
            Math.round(look[0].picture) % 2 ? hasNoMask : matches
          )
        );
      }
      watching = false;
    });

    test('after an edit, and cuts nothing for a style or a hidden mask', async () => {
      const viewport = await openVolume(turnedBy(45), alongBoth);
      const mask = segmentation.get('mask');
      const cuts = countCuts();
      const isGpu = renderBackend === 'gpu';

      mask.display.forViewport(viewport).setStyle({ fillAlpha: 0.9 });
      await wait(100);
      mask.display.forViewport(viewport).setStyle({ fillAlpha: 1 });
      await wait(100);
      cuts.take();
      viewport.setDisplaySetAppearance({
        voiRange: { lower: 0, upper: 254 },
      });
      viewport.render();
      await wait(100);
      if (isGpu) expect(cuts.take()).toBe(0);

      const maskId = viewport
        .getActors()
        .find(({ representationUID }) => representationUID).displaySetId;

      viewport.setDisplaySetAppearance(maskId, { visible: false });
      viewport.scroll(3);
      await wait(100);
      expect(read(viewport)).toSatisfy(hasNoMask);
      if (isGpu) expect(cuts.take()).toBe(0);
      viewport.setDisplaySetAppearance(maskId, { visible: true });
      await settled(viewport);
      if (isGpu) expect(cuts.take()).toBe(1);

      // The voxels change, the view does not.
      maskImages.forEach(({ voxelManager }) =>
        voxelManager.getScalarData().fill(0)
      );
      segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
        'mask'
      );
      await expect
        .poll(() => hasNoMask(read(viewport)), { timeout: 3000 })
        .toBe(true);
    });

    test.each(['auto', '3d', '2d'])(
      'when a slab comes, moves to another path and goes, with texture mode %s',
      async (textureMode) => {
        const stack = addSeries('ct', alongZ);
        const viewport = openPane();
        const [masked, shown] = [10, 12];

        await mount(viewport, {
          orientation: OrientationAxis.AXIAL,
          textureMode,
        });
        const images = imageLoader.createAndCacheDerivedLabelmapImages(
          stack.imageIds
        );

        // Only one image has a mask. A slab around the plane shows it, and a
        // picture of the images on both sides of the plane.
        for (let i = (COUNT * COUNT) / 2; i < COUNT * COUNT; i++) {
          images[masked].voxelManager.setAtIndex(i, masked + 1);
        }
        addMask(images, stack.imageIds);
        viewport.setViewState({
          slice: { kind: 'volumePoint', sliceWorldPoint: [16, 16, shown] },
        });
        await wait(400);

        const isRight = (look: Look) =>
          look.length > 0 &&
          look.every(({ picture, mask }) =>
            picture > shown + 1 ? mask === masked : mask === 'none'
          );
        const painted: Look[] = [];
        const draws = recordDraws(viewport);
        let watching = true;
        const watch = () => {
          painted.push(read(viewport));
          if (watching) requestAnimationFrame(watch);
        };

        requestAnimationFrame(watch);
        for (const slabThickness of [6, 14, 0, 14, 0]) {
          await frame();
          viewport.setDisplaySetAppearance({
            slabThickness,
            blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
          });
          const showsSlab = () => painted.at(-1)[0].picture > shown + 1;

          await expect
            .poll(() => painted.length > 0 && showsSlab() === slabThickness > 0)
            .toBe(true);
          // Nothing that comes after the first right frame is wrong.
          await wait(250);
          expect(showsSlab()).toBe(slabThickness > 0);
          painted.splice(0).forEach((look) => expect(look).toSatisfy(isRight));
          // The CPU draws more than once before the screen does.
          if (renderBackend === 'gpu')
            draws.take().forEach((look) => expect(look).toSatisfy(isRight));
        }
        watching = false;
      }
    );

    test.each([
      ['a slice', {}],
      [
        'a slab on the 3D texture',
        {
          textureMode: '3d',
          appearance: {
            slabThickness: 5,
            blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
          },
        },
      ],
    ])(
      'of a 4D series that changes its phase, on %s',
      async (_name, options) => {
        study = createStudy();
        const viewport = openPane();
        const { imageIds } = study;
        const perPhase = imageIds.length / 20;

        await mount(
          viewport,
          { orientation: OrientationAxis.AXIAL, ...options },
          study.displaySetId
        );
        await viewport.ensureVolume();

        const images =
          imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
        // The picture has the grey 7 times its phase beside its bright disks.
        images.forEach(({ voxelManager, width, height }, index) => {
          for (let i = (width * height) / 2; i < width * height; i++) {
            voxelManager.setAtIndex(i, Math.floor(index / perPhase) + 2);
          }
        });
        addMask(images, imageIds);

        const phases = () => {
          const canvas = viewport.getCanvas();
          const copy = document.createElement('canvas');

          copy.width = canvas.width;
          copy.height = canvas.height;

          const context2d = copy.getContext('2d');

          context2d.drawImage(canvas, 0, 0);

          const [picture, mask] = [30, 46].map((y) => {
            const [left, top] = viewport.worldToCanvas([32, y, 2]);

            return context2d.getImageData(left, top, 1, 1).data;
          });

          return [picture[0] / STEP, isMask(mask) ? mask[0] / STEP : NaN].map(
            Math.round
          );
        };
        const show = (phase?: number) =>
          viewport.setViewState({ dimensionGroupNumber: phase } as never);

        show(3);
        await expect.poll(phases, { timeout: 4000 }).toEqual([3, 3]);
        await wait(150);

        const drawn: number[][] = [];
        const isRight = ([picture, mask]: number[]) => picture === mask;

        viewport.element.addEventListener(Enums.Events.IMAGE_RENDERED, () =>
          drawn.push(phases())
        );
        for (const drawBefore of [true, false]) {
          for (const phase of [5, 8, 11]) {
            await frame();
            if (drawBefore) viewport.render();
            show(phase);
            await frames(4);
            expect(drawn.at(-1)).toEqual([phase, phase]);
            drawn.splice(0).forEach((pair) => expect(pair).toSatisfy(isRight));
          }
        }

        // The pane follows its volume again.
        const volume = cache.getVolume(
          viewport.getVolumeId()
        ) as unknown as Types.IDynamicImageVolume;

        show(undefined);
        await frames(4);
        for (const phase of [2, 6]) {
          viewport.render();
          volume.dimensionGroupNumber = phase;
          await frames(4);
          expect(drawn.at(-1)).toEqual([phase, phase]);
          drawn.splice(0).forEach((pair) => expect(pair).toSatisfy(isRight));
        }
      }
    );
  }
);

test.each([
  ['an image of a stack', { initialImageIdIndex: 12 }],
  ['a slice of a volume', { orientation: turnedBy(90) }],
  [
    'a slab of a volume',
    {
      orientation: turnedBy(90),
      appearance: {
        slabThickness: 14,
        blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
      },
    },
  ],
])(
  'A mask on %s stays on screen when the render backend changes',
  async (_name, options: { appearance?: object }) => {
    const stack = addSeries('ct', () => 12);
    const viewport = openPane();

    setRenderBackend('gpu');
    try {
      await viewport.setDisplaySets({
        displaySetId: 'ct',
        options: {
          ...options,
          appearance: {
            voiRange: { lower: 0, upper: 255 },
            ...options.appearance,
          },
        },
      });
      maskSeries(stack, () => 12);
      await expect
        .poll(() => matches(read(viewport)), { timeout: 3000 })
        .toBe(true);
      await wait(200);

      const painted: Look[] = [];
      let watching = true;
      const watch = () => {
        painted.push(read(viewport));
        if (watching) requestAnimationFrame(watch);
      };

      requestAnimationFrame(watch);
      for (const backend of ['cpu', 'gpu', 'cpu', 'gpu'] as const) {
        setRenderBackend(backend);
        await wait(250);
        expect(viewport.getRenderPlan()[0].draw).toBe(
          backend === 'cpu' ? 'canvas' : 'webgl'
        );
        painted.splice(0).forEach((look) => expect(look).toSatisfy(matches));
      }
      watching = false;
    } finally {
      setRenderBackend('auto');
    }
  }
);
