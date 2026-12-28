import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  cache,
  cornerstoneStreamingDynamicImageVolumeLoader,
  displaySetRegistry,
  Enums,
  imageLoader,
  imageLoadPoolManager,
  init as initCore,
  RenderingEngine,
  utilities,
  volumeLoader,
  type PlanarViewport,
  type StreamingDynamicImageVolume,
  type Types,
  type VolumeViewport3D,
} from '@cornerstonejs/core';
import {
  context,
  destroy as destroyTools,
  Enums as ToolEnums,
  init as initTools,
  segmentation,
} from '@cornerstonejs/tools';
import { greyAt } from './harness/heldImageStack';
import {
  LOSSY_RENDITION,
  registerWadoRsSeries,
  settle,
  SLICE_SPACING,
  type FrameRequest,
  type WadoRsSeries,
} from './harness/wadoRsSeries';

// A slab and a 3D view draw a 4D series from a 3D texture, which gets only the
// slices that changed. A change that did not reach it would stay on the screen as
// old data, so each picture is compared with the voxels of the phase of its pane.
// The series loads through the real WADO-RS loader, and the test answers each
// request.

const { BlendModes, OrientationAxis, RequestType, ViewportType } = Enums;
const { MAXIMUM_INTENSITY_BLEND } = BlendModes;
const SIZE = 256;
const SLICES = 6;
const PHASES = 4;
const ALL = [0, 1, 2, 3, 4, 5];
const VOLUME_ID = 'dynamicTexture:pet';
/** Deeper than the slabs that the CPU projects. */
const SLAB_MM = 24;
/** A point of the volume inside every slab, and beside no edge. */
const COLUMN = 15;
const LOSSY_GREY = 250;
const value = (slice: number, phase: number) => 48 * phase + 6 * slice;
const voiRange = { lower: 0, upper: 255 };
const maxNumRequests = { ...imageLoadPoolManager.maxNumRequests };

type Pane = PlanarViewport | VolumeViewport3D;

let series: WadoRsSeries;
let engines: Map<string, RenderingEngine>;
let elements: HTMLDivElement[];
/** The slices that any 3D texture got, by their number. */
let uploads: { texture: WebGLTexture; slice: number }[];
const takeUploads = () => uploads.splice(0);

beforeEach(() => {
  engines = new Map();
  elements = [];
  uploads = [];

  // vtk.js keeps the functions of a context, so this runs before its first use.
  const { prototype } = WebGL2RenderingContext;
  const { texSubImage3D } = prototype;

  vi.spyOn(prototype, 'texSubImage3D').mockImplementation(function (
    this: WebGL2RenderingContext,
    ...args: unknown[]
  ) {
    uploads.push({
      texture: this.getParameter(this.TEXTURE_BINDING_3D),
      slice: args[4] as number,
    });
    Reflect.apply(texSubImage3D, this, args);
  } as typeof texSubImage3D);

  initCore();
  initTools();
  // Every frame of every phase is asked for at once, so that the test decides
  // which one comes first.
  imageLoadPoolManager.setMaxSimultaneousRequests(RequestType.Prefetch, 100);
  volumeLoader.registerVolumeLoader(
    'dynamicTexture',
    cornerstoneStreamingDynamicImageVolumeLoader
  );
  series = registerWadoRsSeries({
    name: 'pet',
    slices: SLICES,
    phases: PHASES,
    value,
    lossyValue: () => LOSSY_GREY,
  });
  displaySetRegistry.add('pet', {
    imageIds: series.imageIds,
    volumeId: VOLUME_ID,
  });
});

afterEach(async () => {
  segmentation.removeAllSegmentations();
  engines.forEach((engine) => engine.destroy());
  Object.assign(imageLoadPoolManager.maxNumRequests, maxNumRequests);
  cache.purgeCache();
  await series.unregister();
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  destroyTools();
  elements.forEach((element) => element.remove());
  vi.restoreAllMocks();
});

const getVolume = () =>
  cache.getVolume(VOLUME_ID) as unknown as StreamingDynamicImageVolume;
const imageIdOf = (slice: number, phase: number) =>
  series.imageIds[(phase - 1) * SLICES + slice];
const of =
  (phase: number, ...slices: number[]) =>
  (request: FrameRequest) =>
    request.phase === phase &&
    (!slices.length || slices.includes(request.slice));

function createPane(
  viewportId: string,
  type: Enums.ViewportType,
  engineId: string
) {
  const engine = engines.get(engineId) ?? new RenderingEngine(engineId);
  const element = document.createElement('div');

  engines.set(engineId, engine);
  element.style.width = element.style.height = `${SIZE}px`;
  document.body.appendChild(element);
  elements.push(element);
  engine.enableElement({ viewportId, type, element });

  return engine.getViewport<Pane>(viewportId);
}

/** Opens a slab across the slices of the series. */
async function openSlab(
  viewportId: string,
  { phase, engineId = 'left' }: { phase?: number; engineId?: string } = {}
) {
  const pane = createPane(
    viewportId,
    ViewportType.PLANAR,
    engineId
  ) as PlanarViewport;

  await pane.setDisplaySets({
    displaySetId: 'pet',
    options: { renderBackend: 'gpu', orientation: OrientationAxis.SAGITTAL },
  });
  pane.setDisplaySetAppearance('pet', {
    voiRange,
    // expectVoxels compares the source values. A pixel near the centre of a
    // slice can still blend a few percent of the neighbouring slice.
    interpolationType: Enums.InterpolationType.NEAREST,
    slabThickness: SLAB_MM,
    blendMode: MAXIMUM_INTENSITY_BLEND,
  });
  if (phase) {
    pane.setViewState({ dimensionGroupNumber: phase });
  }
  await expect.poll(() => pane.getRenderPlan()[0]?.reslice).toBe('texture3d');

  return pane;
}

/** Opens a 3D view of the series from the side, as its largest values. */
async function openView3D(viewportId: string) {
  const view = createPane(
    viewportId,
    ViewportType.VOLUME_3D,
    'left'
  ) as VolumeViewport3D;

  await view.setDisplaySets({ displaySetId: 'pet' });
  view.setDisplaySetAppearance('pet', {
    voiRange,
    interpolationType: Enums.InterpolationType.NEAREST,
    blendMode: MAXIMUM_INTENSITY_BLEND,
  });
  view.setViewReference({
    ...view.getViewReference(),
    viewPlaneNormal: [1, 0, 0],
    viewUp: [0, 0, 1],
  });

  return view;
}

/** What a pane shows of each slice of the volume. */
const picturesOf = (pane: Pane) =>
  ALL.map((slice) => {
    const [x, y] = pane.worldToCanvas([COLUMN, COLUMN, slice * SLICE_SPACING]);

    return greyAt(pane, x / SIZE, y / SIZE);
  });

/** The voxels of the phase of a pane, by slice, and 0 for a slice without. */
function voxelsOf(pane: Pane) {
  const { voxelManager } = utilities.getViewportVolume(pane, getVolume());

  return ALL.map((slice) =>
    Number(voxelManager.getAtIJK(COLUMN, COLUMN, slice) ?? 0)
  );
}

/** Waits until panes show the voxels of their phase, and fails with what they show. */
async function expectVoxels(...panes: Pane[]) {
  for (const pane of panes) {
    const read = () => {
      const voxels = voxelsOf(pane);
      const isNear = (grey: number, i: number) =>
        Math.abs(grey - voxels[i]) < 3;

      return {
        pane: pane.id,
        slices: picturesOf(pane).map((grey, i) =>
          isNear(grey, i) ? 'right' : `${grey} and not ${voxels[i]}`
        ),
      };
    };

    await expect.poll(read, { timeout: 5000 }).toEqual({
      pane: pane.id,
      slices: ALL.map(() => 'right'),
    });
  }
}

/** The values of a phase whose images on these slices have arrived. */
const phaseValues = (phase: number, slices = ALL) =>
  ALL.map((slice) => (slices.includes(slice) ? value(slice, phase) : 0));

/** Moves the slab by a step, which every pane of a user does all the time. */
async function scroll(...panes: PlanarViewport[]) {
  panes.forEach((pane) => pane.scroll(1));
  await settle();
  panes.forEach((pane) => pane.scroll(-1));
  await settle();
}

/** Opens the whole series in a slab. */
async function openLoaded() {
  const slab = await openSlab('slab');

  await series.finish();
  expect(getVolume().loadStatus.loaded).toBe(true);
  await expectVoxels(slab);
  expect(voxelsOf(slab)).toEqual(phaseValues(1));

  return slab;
}

describe('a 4D series in a 3D texture shows its voxels', () => {
  test('while its images arrive late and out of order', async () => {
    const follows = await openSlab('follows');
    const own = await openSlab('own', { phase: 3 });
    const arrived: Record<number, number[]> = { 1: [], 3: [] };

    await expectVoxels(follows, own);
    for (const [phase, slice] of [
      [3, 4],
      [1, 0],
      [2, 2],
      [3, 0],
      [1, 5],
      [1, 3],
      [3, 2],
    ]) {
      await series.answer(of(phase, slice));
      arrived[phase]?.push(slice);
      // Each pane shows its incomplete phase by itself.
      await expectVoxels(follows, own);
      expect(voxelsOf(follows)).toEqual(phaseValues(1, arrived[1]));
      expect(voxelsOf(own)).toEqual(phaseValues(3, arrived[3]));
    }
    await series.finish();
    await expectVoxels(follows, own);
    expect(voxelsOf(own)).toEqual(phaseValues(3));
  });

  test('through changes of phase, also to one that is loaded in part', async () => {
    const slab = await openSlab('slab');

    await series.answer(of(1));
    await series.answer(of(2, 4, 1));
    for (const [phase, slices] of [
      [1, ALL],
      [2, [1, 4]],
      [3, []],
      [2, [1, 4]],
      [1, ALL],
    ] as const) {
      getVolume().dimensionGroupNumber = phase;
      await expectVoxels(slab);
      expect(voxelsOf(slab)).toEqual(phaseValues(phase, [...slices]));
    }
    await series.answer(of(2, 0));
    getVolume().dimensionGroupNumber = 2;
    await expectVoxels(slab);
    expect(voxelsOf(slab)).toEqual(phaseValues(2, [0, 1, 4]));

    await series.finish();
    const view = await openView3D('view');

    for (const phase of [3, 4, 3, 1]) {
      getVolume().dimensionGroupNumber = phase;
      await expectVoxels(slab, view);
    }
    // A cine changes the phase faster than the panes draw.
    for (let i = 0; i < 12; i++) {
      getVolume().scroll(1);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    getVolume().dimensionGroupNumber = 2;
    slab.setViewState({ dimensionGroupNumber: 4 });
    await expectVoxels(slab, view);
    expect(voxelsOf(slab)).toEqual(phaseValues(4));
    expect(voxelsOf(view)).toEqual(phaseValues(2));
  });

  test('without an image that failed, and with it after a retry', async () => {
    const slab = await openSlab('slab');

    await series.answer(of(1, 2), 'error');
    await series.finish();
    await scroll(slab);
    await expectVoxels(slab);
    expect(voxelsOf(slab)).toEqual(phaseValues(1, [0, 1, 3, 4, 5]));

    getVolume().load();
    await series.finish();
    await expectVoxels(slab);
    expect(voxelsOf(slab)).toEqual(phaseValues(1));
  });

  test('when an image reaches the cache while the volume does not load', async () => {
    const slab = await openSlab('slab');

    await series.answer(of(1, 0));
    getVolume().cancelLoading();
    // These were on their way.
    await series.answer(of(1, 3, 5));
    await scroll(slab);
    await expectVoxels(slab);
    expect(voxelsOf(slab)).toEqual(phaseValues(1, [0, 3, 5]));
  });

  test('after an image is replaced by one with other voxels', async () => {
    const slab = await openLoaded();
    const imageId = imageIdOf(1, 1);
    const image = cache.getImage(imageId);
    const scalarData = new Int16Array(image.rows * image.columns).fill(200);

    cache.removeImageLoadObject(imageId, { force: true });
    cache.putImageSync(imageId, {
      ...image,
      getPixelData: () => scalarData,
      voxelManager: utilities.VoxelManager.createImageVoxelManager({
        width: image.columns,
        height: image.rows,
        numberOfComponents: 1,
        scalarData,
      }),
    } as Types.IImage);
    getVolume().voxelManager.invalidateSlice(1);
    await scroll(slab);
    await expectVoxels(slab);
    expect(voxelsOf(slab)[1]).toBe(200);
  });

  test('when the full image takes the place of a lossy one', async () => {
    const lossy = imageLoader.loadAndCacheImage(imageIdOf(3, 1), {
      retrieveOptions: LOSSY_RENDITION,
    } as Parameters<typeof imageLoader.loadAndCacheImage>[1]);

    await series.answer();
    await lossy;

    const slab = await openSlab('slab');

    await expectVoxels(slab);
    expect(voxelsOf(slab)).toEqual([0, 0, 0, LOSSY_GREY, 0, 0]);
    await series.finish();
    await expectVoxels(slab);
    expect(voxelsOf(slab)).toEqual(phaseValues(1));
  });

  test('after an edit, in every pane that shows the phase', async () => {
    const slab = await openLoaded();
    const other = await openSlab('other', { phase: 2 });
    const view = await openView3D('view');
    const { rows, columns } = cache.getImage(series.imageIds[0]);
    const write = (slice: number, grey: number) => {
      const { voxelManager } = getVolume();

      for (let i = 0; i < rows * columns; i++) {
        voxelManager.setAtIndex(slice * rows * columns + i, grey);
      }
    };

    for (const [slice, grey, announce] of [
      [2, 220, (volume) => volume.markFrameModified(2)],
      [0, 210, (volume) => volume.modified()],
      [5, 200, (volume) => volume.imageData.modified()],
      [
        3,
        190,
        // This names no slice, and the mark names another one.
        (volume) => {
          volume.markFrameModified(1);
          volume.imageData.modified();
        },
      ],
    ] as [number, number, (volume: Types.IImageVolume) => void][]) {
      write(slice, grey);
      announce(getVolume() as unknown as Types.IImageVolume);
      [slab, other, view].forEach((pane) => pane.render());
      await expectVoxels(slab, other, view);
      expect(voxelsOf(slab)[slice]).toBe(grey);
    }
    expect(voxelsOf(other)).toEqual(phaseValues(2));
    // The edit stays with its phase.
    getVolume().dimensionGroupNumber = 3;
    await expectVoxels(slab);
    expect(voxelsOf(slab)).toEqual(phaseValues(3));
    getVolume().dimensionGroupNumber = 1;
    await expectVoxels(slab);
    expect(voxelsOf(slab)[2]).toBe(220);
  });

  test('after its WebGL context was lost', async () => {
    const slab = await openLoaded();
    const view = await openView3D('view');
    const gl = engines
      .get('left')
      .getOffscreenMultiRenderWindow('slab')
      .getOpenGLRenderWindow()
      .get3DContext() as WebGL2RenderingContext;
    const extension = gl.getExtension('WEBGL_lose_context');

    extension.loseContext();
    await expect.poll(() => gl.isContextLost()).toBe(true);
    await settle();
    // The phase changes while nothing can be drawn.
    getVolume().dimensionGroupNumber = 3;
    await settle();
    extension.restoreContext();
    await expect.poll(() => gl.isContextLost()).toBe(false);
    await expectVoxels(slab, view);
    expect(voxelsOf(slab)).toEqual(phaseValues(3));
  });

  test('in several panes, in two engines and in a pane that opens later', async () => {
    const first = await openLoaded();
    const own = await openSlab('own', { phase: 3 });

    getVolume().dimensionGroupNumber = 2;
    await expectVoxels(first, own);

    const second = await openSlab('second');
    const right = await openSlab('right', { engineId: 'right' });
    const panes = [first, own, second, right];

    await expectVoxels(...panes);
    for (const phase of [4, 1]) {
      getVolume().dimensionGroupNumber = phase;
      // The engines take turns with the texture of the volume.
      for (const pane of [right, first, right, second]) {
        await scroll(pane);
        await expectVoxels(pane);
      }
      await expectVoxels(...panes);
      expect(voxelsOf(right)).toEqual(phaseValues(phase));
      expect(voxelsOf(own)).toEqual(phaseValues(3));
    }
  });
});

test('a step sends no slices, and one edit sends one slice per texture', async () => {
  const slab = await openLoaded();
  const other = await openSlab('other');
  const view = await openView3D('view');

  await scroll(slab, other);
  await expectVoxels(slab, other, view);
  // The slabs and the 3D pane can use distinct textures. Record their
  // identities before the edit, so missing and duplicate uploads both fail.
  const textures = new Set(takeUploads().map(({ texture }) => texture));
  expect(textures.size).toBeGreaterThan(0);

  function expectUploads(slices: number[]) {
    const calls = takeUploads();
    expect(calls).toHaveLength(textures.size * slices.length);
    for (const texture of textures) {
      const sent = calls.filter((call) => call.texture === texture);
      expect(sent.map((call) => call.slice).sort()).toEqual(slices);
    }
  }

  for (let i = 1; i < 4; i++) {
    for (const pane of [slab, other]) {
      pane.scroll(i % 2 ? 1 : -1);
      pane.setZoom(1 + i / 10);
      pane.setPan([i, -i]);
      pane.setDisplaySetAppearance('pet', {
        voiRange: { lower: i, upper: 255 },
        slabThickness: SLAB_MM - i,
      });
    }
    view.setDisplaySetAppearance('pet', {
      voiRange: { lower: i, upper: 255 },
    });
    await settle();
  }
  expect(takeUploads()).toEqual([]);

  getVolume().markFrameModified(4);
  [slab, other, view].forEach((pane) => pane.render());
  await settle();
  expectUploads([4]);

  getVolume().dimensionGroupNumber = 2;
  await settle();
  expectUploads(ALL);
});

test('a mask shows on the slices of its own phase only', async () => {
  // Phase 2 has a mask on two of the slices, and the others on each.
  const slicesOf = (phase: number) => (phase === 2 ? [1, 4] : ALL);
  const referencedImageIds = [1, 2, 3, 4].flatMap((phase) =>
    slicesOf(phase).map((slice) => imageIdOf(slice, phase))
  );
  const follows = await openLoaded();
  const own = await openSlab('own', { phase: 2 });
  const masks =
    imageLoader.createAndCacheDerivedLabelmapImages(referencedImageIds);

  masks.forEach(({ voxelManager }) => {
    for (let i = 0; i < voxelManager.getScalarDataLength(); i++) {
      voxelManager.setAtIndex(i, 1);
    }
  });
  segmentation.addSegmentations([
    {
      segmentationId: 'mask',
      segments: { 1: { color: [255, 0, 0] } },
      representation: {
        type: ToolEnums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: masks.map(({ imageId }) => imageId),
          referencedImageIds,
        },
      },
    },
  ]);
  [follows, own].forEach((pane) =>
    context.forViewport(pane).setDefaultStyle('Labelmap', {
      renderOutline: false,
      renderFill: true,
      fillAlpha: 1,
    })
  );

  /** The slices on which a pane shows the mask, in red and not in grey. */
  const maskedSlices = (pane: PlanarViewport) => {
    const canvas = pane.getCanvas();
    const copy = document.createElement('canvas');

    copy.width = canvas.width;
    copy.height = canvas.height;

    const picture = copy.getContext('2d');

    picture.drawImage(canvas, 0, 0);

    return ALL.filter((slice) => {
      const [x, y] = pane.worldToCanvas([
        COLUMN,
        COLUMN,
        slice * SLICE_SPACING,
      ]);
      const [red, green] = picture.getImageData(
        Math.floor((x / SIZE) * canvas.width),
        Math.floor((y / SIZE) * canvas.height),
        1,
        1
      ).data;

      return red - green > 100;
    });
  };

  for (const phase of [1, 2, 3, 2, 4]) {
    getVolume().dimensionGroupNumber = phase;
    await expect
      .poll(() => [maskedSlices(follows), maskedSlices(own)], { timeout: 5000 })
      .toEqual([slicesOf(phase), slicesOf(2)]);
  }

  // An edit sends its slice, and not the whole mask again.
  const { voxelManager } = masks[referencedImageIds.indexOf(imageIdOf(3, 4))];

  await settle();
  takeUploads();
  for (let i = 0; i < voxelManager.getScalarDataLength(); i++) {
    voxelManager.setAtIndex(i, 0);
  }
  segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
    'mask',
    [3]
  );
  await expect
    .poll(() => maskedSlices(follows), { timeout: 5000 })
    .toEqual([0, 1, 2, 4, 5]);
  expect(new Set(takeUploads().map(({ slice }) => slice))).toEqual(
    new Set([3])
  );
});
