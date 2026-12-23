import vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import vtkMapper from '@kitware/vtk.js/Rendering/Core/Mapper';
import vtkSphereSource from '@kitware/vtk.js/Filters/Sources/SphereSource';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  imageLoader,
  init as coreInit,
  RenderingEngine,
  type PlanarViewport,
} from '@cornerstonejs/core';
import {
  destroy,
  Enums as ToolEnums,
  init,
  segmentation,
} from '@cornerstonejs/tools';
import { CanvasFrameRenderPath } from '../../packages/core/src/RenderingEngine/Viewports/Planar/CanvasFrameRenderPath';
import { VtkFrameRenderPath } from '../../packages/core/src/RenderingEngine/Viewports/Planar/VtkFrameRenderPath';
import { registerHeldImageStack, type HeldImageStack } from './harness';

// A pane shows nothing of a display set that is gone: not after the last one is
// removed, not while the next one has no image yet, and not for the frame in
// which another canvas takes over.

const { BlendModes, OrientationAxis, ViewportStatus, ViewportType } = Enums;
const COUNT = 32;
const PANE = 128;
const ALL = Array.from({ length: COUNT }, (_, slice) => slice);
const GREYS = { ct: 80, pt: 200, mr: 140 };

let stacks: Record<string, HeldImageStack> = {};
let engine: RenderingEngine | undefined;
let element: HTMLDivElement | undefined;

beforeEach(() => {
  coreInit();
  init();
  Object.entries(GREYS).forEach(([name, grey]) => {
    stacks[name] = registerHeldImageStack({
      name,
      modality: name === 'pt' ? 'PT' : 'CT',
      sliceCount: COUNT,
      value: () => grey,
    });
    displaySetRegistry.add(name, { imageIds: stacks[name].imageIds });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  segmentation.removeAllSegmentations();
  engine?.destroy();
  engine = undefined;
  cache.purgeCache();
  Object.values(stacks).forEach((stack) => stack.unregister());
  stacks = {};
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  element?.remove();
  destroy();
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

  return engine.getViewport<PlanarViewport>('pane');
}

/** The colour that the user sees in the middle, or 'empty'. */
function seen({ element }: PlanarViewport, x = 0.5, y = 0.5) {
  // A pane has a canvas for the GPU and one for the CPU, and shows one.
  const [canvas] = [...element.querySelectorAll('canvas')].filter(
    (each) => getComputedStyle(each).display !== 'none'
  );
  const copy = document.createElement('canvas').getContext('2d');

  copy.drawImage(
    canvas,
    Math.floor(canvas.width * x),
    Math.floor(canvas.height * y),
    1,
    1,
    0,
    0,
    1,
    1
  );

  const [red, green, blue] = copy.getImageData(0, 0, 1, 1).data;

  if (red === green && green === blue) {
    if (!red) return 'empty';

    return (
      Object.entries(GREYS).find(([, grey]) => grey === red)?.[0] ?? `${red}`
    );
  }

  return `${red},${green},${blue}`;
}

/** What the user sees while `act` runs and shortly after it, each once. */
async function seenDuring(
  viewport: PlanarViewport,
  act: () => Promise<unknown> | void
) {
  const pictures: string[] = [];
  let watching = true;
  const watch = () => {
    const picture = seen(viewport);

    if (pictures.at(-1) !== picture) pictures.push(picture);
    if (watching) requestAnimationFrame(watch);
  };

  watch();
  await act();
  await wait(150);
  watching = false;

  return pictures;
}

const views = {
  'a stack': {},
  'a volume in its own plane': { orientation: OrientationAxis.AXIAL },
  'a volume across its images': { orientation: OrientationAxis.SAGITTAL },
  'a slab': {
    orientation: OrientationAxis.CORONAL,
    appearance: {
      slabThickness: 10,
      blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
    },
  },
} as Record<string, Record<string, unknown>>;

const mount = (
  viewport: PlanarViewport,
  renderBackend: string,
  displaySetId: string,
  options: Record<string, unknown> = {}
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

const sees = (viewport: PlanarViewport, picture: string) =>
  expect
    .poll(() => seen(viewport), { interval: 20, timeout: 3000 })
    .toBe(picture);

describe.each(['gpu', 'cpu'] as const)('A pane on the %s', (on) => {
  describe.each(Object.entries(views))('with %s', (name, options) => {
    async function open(displaySetId = 'ct') {
      const viewport = openPane();

      await mount(viewport, on, displaySetId, options);
      await sees(viewport, displaySetId);
      await wait(100);

      return viewport;
    }

    test('is empty when its last display set goes', async () => {
      const viewport = await open();

      viewport.removeDisplaySet('ct');
      await sees(viewport, 'empty');
      expect(viewport.viewportStatus).toBe(ViewportStatus.NO_DATA);

      // Another render of the pane or of the engine changes nothing.
      viewport.render();
      engine.render();
      await wait(80);
      expect(seen(viewport)).toBe('empty');
      expect(viewport.viewportStatus).toBe(ViewportStatus.NO_DATA);

      // It works as before, and an empty list empties it too.
      await mount(viewport, on, 'pt', options);
      await sees(viewport, 'pt');
      await viewport.setDisplaySets();
      await sees(viewport, 'empty');
      expect(viewport.viewportStatus).toBe(ViewportStatus.NO_DATA);
    });

    test('keeps the layer that is left', async () => {
      const viewport = await open();

      await viewport.addDisplaySet('pt', {
        role: 'overlay',
        renderBackend: on,
        appearance: { voiRange: { lower: 0, upper: 255 }, opacity: 1 },
      } as never);
      await sees(viewport, 'pt');
      viewport.removeDisplaySet('ct');
      await wait(150);
      expect(seen(viewport)).toBe('pt');
      viewport.removeDisplaySet('pt');
      await sees(viewport, 'empty');
    });

    test('is empty when a mask was the last to go', async () => {
      const viewport = await open();
      const images = imageLoader.createAndCacheDerivedLabelmapImages(
        stacks.ct.imageIds
      );

      images.forEach(({ voxelManager }) =>
        voxelManager.getScalarData().fill(1)
      );
      segmentation.addSegmentations([
        {
          segmentationId: 'mask',
          segments: { 1: { color: [255, 0, 0] } },
          representation: {
            type: ToolEnums.SegmentationRepresentations.Labelmap,
            data: {
              imageIds: images.map(({ imageId }) => imageId),
              referencedImageIds: stacks.ct.imageIds,
            },
          },
        },
      ] as never);
      await expect.poll(() => seen(viewport)).toMatch(/,/);
      viewport.removeDisplaySet('ct');
      await wait(100);
      segmentation.removeSegmentation('mask');
      await expect.poll(() => viewport.getDisplaySets()).toEqual([]);
      await sees(viewport, 'empty');
    });

    test('goes from one picture to the next without an empty frame', async () => {
      const viewport = await open();

      expect(
        await seenDuring(viewport, () => mount(viewport, on, 'pt', options))
      ).toEqual(['ct', 'pt']);
      // Of mounts that overlap only the last one shows.
      expect(
        await seenDuring(viewport, () =>
          Promise.all(
            ['ct', 'pt', 'mr'].map((id) => mount(viewport, on, id, options))
          )
        )
      ).toEqual(['pt', 'mr']);
      expect(viewport.getDisplaySets()).toHaveLength(1);
      // A removal during a mount leaves the new display set alone.
      expect(
        await seenDuring(viewport, async () => {
          const mounted = mount(viewport, on, 'ct', options);

          viewport.removeDisplaySet('mr');
          await mounted;
        })
      ).toEqual(expect.arrayContaining(['ct']));
      expect(seen(viewport)).toBe('ct');
    });

    test('shows nothing of the display set before while the next has no image', async () => {
      const viewport = await open();
      const isStack = name === 'a stack';

      stacks.pt.hold(...ALL);
      const mounted = mount(viewport, on, 'pt', options);

      await wait(200);
      if (isStack) {
        // A stack mounts with its first image, so the one before is shown, and
        // is still there for the application. It can take it away.
        expect(viewport.getDisplaySets()[0].displaySetId).toBe('ct');
        expect(seen(viewport)).toBe('ct');
        viewport.removeDisplaySet('ct');
        await sees(viewport, 'empty');
      } else {
        expect(viewport.getDisplaySets()[0].displaySetId).toBe('pt');
        expect(seen(viewport)).toBe('empty');
        viewport.setZoom(1.5);
        await wait(60);
        expect(seen(viewport)).toBe('empty');
      }
      stacks.pt.release(...ALL);
      await mounted;
      await sees(viewport, 'pt');
    });

    test('takes its picture along to the other canvas', async () => {
      const other = on === 'gpu' ? 'cpu' : 'gpu';
      const viewport = await open();

      // The canvas of this backend keeps a frame of the first display set.
      expect(
        await seenDuring(viewport, () => mount(viewport, other, 'pt', options))
      ).toEqual(['ct', 'pt']);
      expect(
        await seenDuring(viewport, () => mount(viewport, on, 'mr', options))
      ).toEqual(['pt', 'mr']);

      await mount(viewport, other, 'pt', options);
      await sees(viewport, 'pt');
      viewport.removeDisplaySet('pt');
      await sees(viewport, 'empty');
      expect(
        await seenDuring(viewport, () => mount(viewport, on, 'ct', options))
      ).toEqual(['empty', 'ct']);
    });
  });
});

test.each([
  ['gpu', VtkFrameRenderPath],
  ['cpu', CanvasFrameRenderPath],
] as const)(
  'A pane on the %s keeps its picture while the next one takes several frames to mount',
  async (on, RenderPath) => {
    const viewport = openPane();

    await mount(viewport, on, 'ct');
    await sees(viewport, 'ct');

    const { addData } = RenderPath.prototype;

    vi.spyOn(RenderPath.prototype, 'addData').mockImplementation(
      async function (this: never, ...args: never[]) {
        await wait(120);

        return (addData as (...args: never[]) => never).apply(this, args);
      } as never
    );
    expect(await seenDuring(viewport, () => mount(viewport, on, 'pt'))).toEqual(
      ['ct', 'pt']
    );
  }
);

test('A pane on the gpu keeps the props of the application when it is empty', async () => {
  const viewport = openPane();

  await mount(viewport, 'gpu', 'ct', { orientation: OrientationAxis.AXIAL });
  await sees(viewport, 'ct');

  const { focalPoint } = viewport.getResolvedView().toICamera();
  const actor = vtkActor.newInstance();
  const mapper = vtkMapper.newInstance();
  const sphere = vtkSphereSource.newInstance({ center: focalPoint, radius: 6 });

  mapper.setInputConnection(sphere.getOutputPort());
  actor.setMapper(mapper);
  actor.getProperty().setColor(0, 1, 0);
  actor.getProperty().setLighting(false);
  viewport.getRenderer().addActor(actor);
  viewport.render();
  await sees(viewport, '0,255,0');

  viewport.removeDisplaySet('ct');
  await expect.poll(() => seen(viewport, 0.1, 0.1)).toBe('empty');
  expect(seen(viewport)).toBe('0,255,0');
});
