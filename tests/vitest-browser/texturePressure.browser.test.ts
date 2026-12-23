import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  cache,
  cornerstoneStreamingDynamicImageVolumeLoader,
  displaySetRegistry,
  Enums,
  imageLoader,
  imageLoadPoolManager,
  ImageVolume,
  init as coreInit,
  RenderingEngine,
  volumeLoader,
  type PlanarViewport,
  type Types,
  type VolumeViewport3D,
} from '@cornerstonejs/core';
import {
  context,
  destroy,
  Enums as ToolEnums,
  init,
  segmentation,
} from '@cornerstonejs/tools';
import { PlanarRenderPathDecisionService } from '../../packages/core/src/RenderingEngine/Viewports/Planar/PlanarRenderPathDecisionService';
import { createStudy } from '../../packages/tools/examples/viewportDisplay/createStudy';
import { registerHeldImageStack, type HeldImageStack } from './harness';
import { registerWadoRsSeries, SLICE_SPACING } from './harness/wadoRsSeries';

// An application can limit the texture memory. A pane whose 3D texture has no
// room then shows the same view another way, or nothing and says so. It never
// shows another dimension group. Every draw is read: the grey of a point names
// the dimension group of the picture, the red beside it the one of the mask.

const { BlendModes, OrientationAxis, RequestType, ViewportType } = Enums;
const { Labelmap } = ToolEnums.SegmentationRepresentations;
const MIP = BlendModes.MAXIMUM_INTENSITY_BLEND;
const GROUPS = 20;
const STEP = 7;
const voiRange = { lower: 0, upper: 255 };

let study: ReturnType<typeof createStudy> | undefined;
let stack: HeldImageStack | undefined;
let engine: RenderingEngine;
let elements: HTMLDivElement[] = [];
const cleanups: Array<() => void | Promise<void>> = [];

beforeEach(() => {
  coreInit();
  init();
  engine = new RenderingEngine('engine');
});

afterEach(async () => {
  vi.restoreAllMocks();
  ImageVolume.setTextureBudget(0);
  segmentation.removeAllSegmentations();
  engine.destroy();
  for (const cleanup of cleanups.splice(0)) await cleanup();
  study?.dispose();
  study = undefined;
  cache.purgeCache();
  stack?.unregister();
  stack = undefined;
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  elements.forEach((element) => element.remove());
  elements = [];
  destroy();
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function openElement(viewportId: string, type: Enums.ViewportType) {
  const element = document.createElement('div');

  element.style.cssText = 'width:192px;height:192px;float:left';
  document.body.appendChild(element);
  elements.push(element);
  engine.enableElement({ viewportId, type, element } as never);

  return element;
}

function pixelsOf(viewport: PlanarViewport | VolumeViewport3D) {
  const canvas = viewport.getCanvas();
  const copy = document.createElement('canvas');

  copy.width = canvas.width;
  copy.height = canvas.height;

  const context2d = copy.getContext('2d', { willReadFrequently: true });

  context2d.drawImage(canvas, 0, 0);

  return {
    all: () => context2d.getImageData(0, 0, copy.width, copy.height).data,
    at: (world: Types.Point3) => {
      const [x, y] = viewport.worldToCanvas(world).map(Math.floor);

      return Array.from(context2d.getImageData(x, y, 1, 1).data);
    },
  };
}

type Look = { picture: number; mask?: number };

/** The dimension groups that a pane shows, of the picture and of the mask. */
function read(viewport: PlanarViewport): Look {
  const { at } = pixelsOf(viewport);
  const [picture] = at([28, 44, 2]);
  const [red, green, blue] = at([36, 44, 2]);

  return {
    picture: Math.round(picture / STEP),
    ...(blue === 255 && green === 0 && { mask: Math.round(red / 10) }),
  };
}

const slabOptions = {
  renderBackend: 'gpu',
  textureMode: '3d',
  orientation: OrientationAxis.AXIAL,
  appearance: { voiRange, slabThickness: 5, blendMode: MIP },
};

/** A slab of the 4D study on a 3D texture, with every draw that it makes. */
async function openPane(viewportId: string, group?: number) {
  const element = openElement(viewportId, ViewportType.PLANAR);
  const viewport = engine.getViewport<PlanarViewport>(viewportId);
  const draws: Look[] = [];

  context.forViewport(viewport).setDefaultStyle('Labelmap', {
    renderOutline: false,
    renderFill: true,
    fillAlpha: 1,
    smoothEdges: false,
  });
  if (group) viewport.setViewState({ dimensionGroupNumber: group } as never);
  element.addEventListener(Enums.Events.IMAGE_RENDERED, () =>
    draws.push(read(viewport))
  );
  await viewport.setDisplaySets({
    displaySetId: study.displaySetId,
    options: slabOptions,
  } as never);
  await viewport.ensureVolume();

  return { viewport, draws };
}

type Pane = Awaited<ReturnType<typeof openPane>>;

const pin = ({ viewport }: Pane, group?: number) =>
  viewport.setViewState({ dimensionGroupNumber: group } as never);
const volumeOf = ({ viewport }: Pane) =>
  cache.getVolume(
    viewport.getVolumeId()
  ) as unknown as Types.IDynamicImageVolume;
const planOf = ({ viewport }: Pane) =>
  viewport
    .getRenderPlan()
    .map(({ reslice, reason }) =>
      reason === 'textureBudget' ? reason : reslice
    );
const shows = (pane: Pane, look: Look) =>
  expect
    .poll(() => read(pane.viewport), { interval: 20, timeout: 4000 })
    .toEqual(look);

/** Every draw since the last call shows one of these groups, with its mask. */
function expectDraws({ draws }: Pane, groups: number[], masked = false) {
  draws.splice(0).forEach(({ picture, mask }) => {
    expect(groups).toContain(picture);
    if (masked) expect(mask).toBe(picture);
  });
}

/** No more texture memory than the panes hold now. */
const closeBudget = () =>
  ImageVolume.setTextureBudget(ImageVolume.textureBytesUsed);

/** A mask whose label is the dimension group, over the right half. */
function addMask() {
  const { imageIds } = study;
  const images = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  const perGroup = imageIds.length / GROUPS;

  images.forEach(({ voxelManager }, index) => {
    for (let y = 0; y < 64; y++) {
      for (let x = 32; x < 64; x++) {
        voxelManager.setAtIndex(y * 64 + x, Math.floor(index / perGroup) + 1);
      }
    }
  });
  segmentation.addSegmentations([
    {
      segmentationId: 'mask',
      segments: Object.fromEntries(
        Array.from({ length: GROUPS }, (_, group) => [
          group + 1,
          { color: [(group + 1) * 10, 0, 255] },
        ])
      ),
      representation: {
        type: Labelmap,
        data: {
          imageIds: images.map(({ imageId }) => imageId),
          referencedImageIds: imageIds,
        },
      },
    },
  ] as never);
}

describe('A slab of a 4D series over the texture budget', () => {
  test('shows its own dimension group, and takes its texture when there is room', async () => {
    study = createStudy();
    const pinned = await openPane('pinned');
    const follows = await openPane('follows');

    volumeOf(pinned).dimensionGroupNumber = 6;
    await shows(pinned, { picture: 6 });
    await shows(follows, { picture: 6 });
    closeBudget();
    await wait(50);
    pinned.draws.length = follows.draws.length = 0;

    pin(pinned, 9);
    await shows(pinned, { picture: 9 });
    expect(pinned.viewport.getViewReference().dimensionGroupNumber).toBe(9);
    expect(planOf(pinned)).toEqual(['textureBudget']);
    expect(planOf(follows)).toEqual(['texture3d']);
    expect(pinned.viewport.getFidelityState().issues).toBeUndefined();
    expectDraws(pinned, [9]);

    // Each pane goes its own way.
    volumeOf(pinned).dimensionGroupNumber = 7;
    await shows(follows, { picture: 7 });
    pin(pinned, 12);
    await shows(pinned, { picture: 12 });
    expectDraws(pinned, [9, 12]);
    expectDraws(follows, [6, 7]);

    // The other pane gives its texture back.
    engine.disableElement('follows');
    await expect.poll(() => planOf(pinned)).toEqual(['texture3d']);
    await shows(pinned, { picture: 12 });
    expect(ImageVolume.textureBytesUsed).toBeLessThanOrEqual(
      ImageVolume.textureBudget
    );
    pin(pinned, undefined);
    await shows(pinned, { picture: 7 });
    expectDraws(pinned, [12, 7]);
  });

  test('keeps the group that it shares with the volume when the volume moves on', async () => {
    study = createStudy();
    const pinned = await openPane('pinned');
    const follows = await openPane('follows');

    addMask();
    volumeOf(pinned).dimensionGroupNumber = 6;
    await shows(pinned, { picture: 6, mask: 6 });
    await shows(follows, { picture: 6, mask: 6 });
    closeBudget();
    await wait(50);
    pinned.draws.length = 0;

    pin(pinned, 6);
    await wait(100);
    for (const group of [7, 8, 6, 9]) {
      volumeOf(pinned).dimensionGroupNumber = group;
      await shows(follows, { picture: group, mask: group });
      await shows(pinned, { picture: 6, mask: 6 });
    }
    expectDraws(pinned, [6], true);
  });

  test('uses the room of its own texture when it is alone', async () => {
    study = createStudy();
    const pane = await openPane('alone');

    addMask();
    await shows(pane, { picture: 1, mask: 1 });
    closeBudget();
    await wait(50);
    pane.draws.length = 0;

    for (const group of [9, 4, undefined, 15]) {
      pin(pane, group);
      await shows(pane, { picture: group ?? 1, mask: group ?? 1 });
      expect(planOf(pane)).toEqual(['texture3d', 'texture3d']);
      expect(ImageVolume.textureBytesUsed).toBeLessThanOrEqual(
        ImageVolume.textureBudget
      );
    }
    expectDraws(pane, [1, 9, 4, 15], true);
  });

  test('keeps the masks and the groups of three panes apart through a cine and a change of the budget', async () => {
    study = createStudy();
    const [first, second, follows] = [
      await openPane('first'),
      await openPane('second'),
      await openPane('follows'),
    ];
    const panes = [first, second, follows];

    addMask();
    for (const pane of panes) await shows(pane, { picture: 1, mask: 1 });
    closeBudget();
    const used = ImageVolume.textureBytesUsed;
    await wait(50);
    panes.forEach(({ draws }) => (draws.length = 0));

    for (const group of [9, 10, 11, 12]) {
      pin(first, group);
      pin(second, group + 4);
      await wait(40);
    }
    await shows(first, { picture: 12, mask: 12 });
    await shows(second, { picture: 16, mask: 16 });
    for (const pane of [first, second]) {
      expect(planOf(pane)).toEqual(['textureBudget', 'textureBudget']);
    }
    expect(planOf(follows)).toEqual(['texture3d', 'texture3d']);
    expectDraws(first, [9, 10, 11, 12], true);
    expectDraws(second, [13, 14, 15, 16], true);

    // Room for some of the textures, then for all of them.
    for (const budget of [2 * used, 0]) {
      ImageVolume.setTextureBudget(budget);
      await expect
        .poll(
          () =>
            [first, second].flatMap(planOf).filter((r) => r === 'texture3d')
              .length,
          { timeout: 4000 }
        )
        .toBe(budget ? 2 : 4);
      await shows(first, { picture: 12, mask: 12 });
      await shows(second, { picture: 16, mask: 16 });
    }
    expectDraws(first, [12], true);
    expectDraws(second, [16], true);
    expectDraws(follows, [1], true);
  });

  test('gives the last room to one of two panes that wait for it', async () => {
    study = createStudy();
    const [first, second] = [await openPane('first'), await openPane('second')];

    await openPane('follows');
    closeBudget();
    await wait(50);
    first.draws.length = second.draws.length = 0;
    pin(first, 9);
    pin(second, 14);
    await shows(first, { picture: 9 });
    await shows(second, { picture: 14 });

    engine.disableElement('follows');
    await expect
      .poll(() => [first, second].flatMap(planOf).sort(), { timeout: 4000 })
      .toEqual(['texture3d', 'textureBudget']);
    await wait(150);
    await shows(first, { picture: 9 });
    await shows(second, { picture: 14 });
    expectDraws(first, [9]);
    expectDraws(second, [14]);
  });

  test('mounts, and changes its slab, on its own dimension group', async () => {
    study = createStudy();
    await openPane('follows');
    addMask();
    await wait(300);
    closeBudget();

    const pane = await openPane('pinned', 9);

    await shows(pane, { picture: 9, mask: 9 });
    expect(planOf(pane)).toEqual(['textureBudget', 'textureBudget']);
    pane.draws.splice(0).forEach(({ picture }) => expect(picture).toBe(9));

    for (const slabThickness of [0, 5, 3]) {
      pane.viewport.setDisplaySetAppearance({
        slabThickness,
        blendMode: MIP,
      });
      await wait(200);
      await shows(pane, { picture: 9, mask: 9 });
    }

    // It never had a texture, and gets one all the same.
    engine.disableElement('follows');
    await expect
      .poll(() => planOf(pane), { timeout: 4000 })
      .toEqual(['texture3d', 'texture3d']);
    await shows(pane, { picture: 9, mask: 9 });
    expectDraws(pane, [9], true);
  });

  test.each([
    ['along the images', OrientationAxis.AXIAL, MIP],
    [
      'along the images',
      OrientationAxis.AXIAL,
      BlendModes.AVERAGE_INTENSITY_BLEND,
    ],
    ['across the images', OrientationAxis.SAGITTAL, MIP],
    [
      'oblique',
      {
        viewPlaneNormal: [0.6, 0, -0.8] as Types.Point3,
        viewUp: [0, -1, 0] as Types.Point3,
      },
      MIP,
    ],
  ])(
    'has the picture of the texture, %s (%#)',
    async (_name, orientation, blendMode) => {
      study = createStudy(undefined, undefined, 20);
      const pictureOf = async (viewportId: string, plan: string) => {
        const pane = await openPane(viewportId, 9);

        pane.viewport.setViewState({ orientation });
        pane.viewport.setDisplaySetAppearance({ slabThickness: 12, blendMode });
        await expect.poll(() => planOf(pane)).toEqual([plan]);
        await wait(300);

        return pixelsOf(pane.viewport).all();
      };
      const onTexture = await pictureOf('texture', 'texture3d');

      // Nothing new fits. What the first pane holds stays.
      ImageVolume.setTextureBudget(1);
      const onCpu = await pictureOf('pressure', 'textureBudget');
      let different = 0;
      let lit = 0;

      for (let i = 0; i < onTexture.length; i += 4) {
        if (onTexture[i]) lit++;
        if (Math.abs(onTexture[i] - onCpu[i]) > 8) different++;
      }
      expect(lit).toBeGreaterThan(1000);
      // The samplers differ by a pixel at sharp edges of a tilted plane.
      expect(different / lit).toBeLessThan(0.03);
    }
  );

  test('blends over a CT as with its texture', async () => {
    const slices = 6;

    imageLoadPoolManager.setMaxSimultaneousRequests(RequestType.Prefetch, 100);
    volumeLoader.registerVolumeLoader(
      'pressure',
      cornerstoneStreamingDynamicImageVolumeLoader
    );
    stack = registerHeldImageStack({
      name: 'ct',
      sliceCount: slices,
      value: () => 40,
      position: (slice) => slice * SLICE_SPACING,
    });
    const series = registerWadoRsSeries({
      name: 'pet',
      slices,
      phases: 4,
      frameOfReferenceUID: 'held-frame',
      value: (slice, phase) => 48 * phase + 6 * slice,
    });

    cleanups.push(() => series.unregister());
    displaySetRegistry.add('ct', { imageIds: stack.imageIds });
    displaySetRegistry.add('pet', {
      imageIds: series.imageIds,
      volumeId: 'pressure:pet',
    });

    const slab = { slabThickness: 9, blendMode: MIP, voiRange };
    const open = async (viewportId: string) => {
      openElement(viewportId, ViewportType.PLANAR);
      const viewport = engine.getViewport<PlanarViewport>(viewportId);
      const options = { ...slabOptions, appearance: slab };

      await viewport.setDisplaySets(
        { displaySetId: 'ct', options } as never,
        {
          displaySetId: 'pet',
          options: {
            ...options,
            role: 'overlay',
            appearance: { ...slab, opacity: 0.5 },
          },
        } as never
      );
      return viewport;
    };
    const onTexture = await open('texture');

    await series.answer(() => true);
    const greyOf = (viewport: PlanarViewport) =>
      pixelsOf(viewport).at([15, 15, 2 * SLICE_SPACING])[0];
    const pinnedGrey = async (viewport: PlanarViewport, overlay: string) => {
      viewport.setViewState({ dimensionGroupNumber: 3 } as never);
      await expect
        .poll(() => viewport.getRenderPlan().map(({ reason }) => reason))
        .toEqual(['texture3d', overlay]);
      await expect
        .poll(() => greyOf(viewport), { timeout: 4000 })
        .toBeGreaterThan(80);
      await wait(200);

      return greyOf(viewport);
    };
    const expected = await pinnedGrey(onTexture, 'texture3d');

    // Nothing new fits. What the first pane holds stays.
    ImageVolume.setTextureBudget(1);
    const grey = await pinnedGrey(await open('pressure'), 'textureBudget');

    expect(Math.abs(grey - expected)).toBeLessThanOrEqual(2);
  });
});

test('A slab of a volume without room for its texture shows its picture, and the texture later', async () => {
  stack = registerHeldImageStack({
    name: 'ct',
    sliceCount: 32,
    value: () => 80,
  });
  displaySetRegistry.add('ct', { imageIds: stack.imageIds });
  ImageVolume.setTextureBudget(1);
  openElement('pane', ViewportType.PLANAR);
  const viewport = engine.getViewport<PlanarViewport>('pane');
  const grey = () => pixelsOf(viewport).at([16, 16, 16])[0];

  await viewport.setDisplaySets({
    displaySetId: 'ct',
    options: slabOptions,
  } as never);
  await expect.poll(grey, { timeout: 4000 }).toBe(80);
  expect(viewport.getRenderPlan()[0].reason).toBe('textureBudget');

  ImageVolume.setTextureBudget(0);
  await expect
    .poll(() => viewport.getRenderPlan()[0].reslice)
    .toBe('texture3d');
  await wait(100);
  expect(grey()).toBe(80);
});

test('A slab without a CPU path, as of colours, shows nothing and says so', async () => {
  study = createStudy();
  const pinned = await openPane('pinned');

  await openPane('follows');
  closeBudget();
  await shows(pinned, { picture: 1 });
  await wait(50);
  pinned.draws.length = 0;
  // The CPU cuts one value per voxel only. Such a volume stays on its texture.
  vi.spyOn(
    PlanarRenderPathDecisionService.prototype as never,
    'decideSliceOnCpu'
  ).mockReturnValue({ sampled: false, reason: 'notSampled' } as never);

  pin(pinned, 9);
  await shows(pinned, { picture: 0 });
  expect(planOf(pinned)).toEqual(['texture3d']);
  expect(pinned.viewport.getFidelityState()).toMatchObject({
    shownState: 'unavailable',
    issues: [{ code: 'notEnoughTextureMemory' }],
  });

  engine.disableElement('follows');
  await shows(pinned, { picture: 9 });
  expect(pinned.viewport.getFidelityState().issues).toBeUndefined();
  expectDraws(pinned, [0, 9]);
});

describe('A 3D pane of a 4D series over the texture budget', () => {
  async function open(viewportId: string) {
    openElement(viewportId, ViewportType.VOLUME_3D);
    const viewport = engine.getViewport<VolumeViewport3D>(viewportId);

    await viewport.setDisplaySets({ displaySetId: study.displaySetId });
    viewport.setDisplaySetAppearance(study.displaySetId, {
      blendMode: MIP,
      voiRange,
    } as never);

    return viewport;
  }
  /** The dimension group in the middle, 0 for nothing. */
  const groupOf = (viewport: VolumeViewport3D) => {
    const { all } = pixelsOf(viewport);
    const pixels = all();

    return Math.round(pixels[4 * (96 * 192 + 96)] / STEP);
  };
  const shows3D = (viewport: VolumeViewport3D, group: number) =>
    expect.poll(() => groupOf(viewport), { timeout: 5000 }).toBe(group);

  test('shows nothing and says so, and recovers when there is room', async () => {
    study = createStudy();
    const pinned = await open('pinned');
    const follows = await open('follows');
    const volume = cache
      .getVolumes()
      .find((each) =>
        each.isDynamicVolume?.()
      ) as unknown as Types.IDynamicImageVolume;
    const states: string[] = [];
    const drawn: number[] = [];

    volume.dimensionGroupNumber = 6;
    await shows3D(pinned, 6);
    await shows3D(follows, 6);
    closeBudget();
    await wait(50);
    pinned.element.addEventListener(
      Enums.Events.VIEWPORT_FIDELITY_CHANGED,
      () => states.push(pinned.getFidelityState().shownState)
    );
    pinned.element.addEventListener(Enums.Events.IMAGE_RENDERED, () =>
      drawn.push(groupOf(pinned))
    );

    const pinTo = (dimensionGroupNumber?: number) =>
      pinned.setViewState({ dimensionGroupNumber } as never);

    pinTo(9);
    await shows3D(pinned, 0);
    const state = pinned.getFidelityState();

    expect(states).toContain('unavailable');
    expect(state).toMatchObject({
      shownState: 'unavailable',
      lossy: true,
      transient: false,
      cause: 'memoryBudget',
      issues: [{ code: 'notEnoughTextureMemory' }],
    });
    expect(state.issues[0].message).toContain('Dimension group 9');
    expect(groupOf(follows)).toBe(6);

    // The texture of the volume serves while it has the same group.
    pinTo(6);
    await shows3D(pinned, 6);
    expect(pinned.getFidelityState().issues).toBeUndefined();
    volume.dimensionGroupNumber = 7;
    await shows3D(follows, 7);
    await shows3D(pinned, 0);
    volume.dimensionGroupNumber = 6;
    await shows3D(pinned, 6);

    pinTo(9);
    await shows3D(pinned, 0);
    engine.disableElement('follows');
    await shows3D(pinned, 9);
    expect(pinned.getFidelityState().issues).toBeUndefined();
    expect(drawn.every((group) => [0, 6, 9].includes(group))).toBe(true);
  });
});
