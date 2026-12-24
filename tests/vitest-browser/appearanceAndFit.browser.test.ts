import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  cache,
  cornerstoneStreamingImageVolumeLoader,
  displaySetRegistry,
  Enums,
  geometryLoader,
  imageLoader,
  init as initCore,
  metaData,
  RenderingEngine,
  resetGpuSettingsPreset,
  resetRenderingCapabilities,
  setGpuSettingsPreset,
  setLossyDownsampling,
  utilities,
  volumeLoader,
  type PlanarViewport,
  type Types,
  type VolumeViewport3D,
} from '@cornerstonejs/core';
import {
  addTool,
  context,
  destroy,
  Enums as ToolEnums,
  init as initTools,
  segmentation,
  ToolGroupManager,
  utilities as toolUtilities,
  WindowLevelTool,
} from '@cornerstonejs/tools';
import {
  mouseDrag,
  recordEvents,
  registerHeldImageStack,
  type HeldImageStack,
  type HeldStackOptions,
} from './harness';
import { wait } from './harness/wait';

// What a pane looks like when it opens, when its look is changed and reset, when
// it scrolls to another kind of image and when a 3D view turns, in pixels.

const {
  Events,
  GeometryType,
  InterpolationType,
  MeshType,
  OrientationAxis,
  RenderBackends,
  ViewportType,
} = Enums;
const { AXIAL, SAGITTAL } = OrientationAxis;
const { NEAREST } = InterpolationType;
const { CAMERA_MODIFIED, DISPLAY_SET_APPEARANCE_CHANGED, NEW_IMAGE } = Events;
const SIZE = 32;
const PANE = 320;
const FULL = { lower: 0, upper: 255 };
const BACKENDS = ['GPU', 'CPU'] as const;

type Pane = PlanarViewport | VolumeViewport3D;

let engine: RenderingEngine | undefined;
let stacks: HeldImageStack[] = [];
let elements: HTMLDivElement[] = [];
let geometryIds: string[] = [];

beforeEach(() => {
  initCore();
  initTools();
  volumeLoader.registerVolumeLoader(
    'appearance',
    cornerstoneStreamingImageVolumeLoader
  );
});

afterEach(() => {
  segmentation.removeAllSegmentations();
  ToolGroupManager.destroy();
  engine?.destroy();
  engine = undefined;
  geometryIds.forEach((id) => cache.removeGeometryLoadObject(id));
  geometryIds = [];
  cache.purgeCache();
  stacks.forEach((stack) => stack.unregister());
  stacks = [];
  displaySetRegistry.clear();
  utilities.calibratedPixelSpacingMetadataProvider.clear();
  metaData.removeProvider(
    utilities.calibratedPixelSpacingMetadataProvider.get as never
  );
  imageLoader.unregisterAllImageLoaders();
  elements.forEach((element) => element.remove());
  elements = [];
  setLossyDownsampling({ final: false });
  resetGpuSettingsPreset();
  destroy();
  vi.restoreAllMocks();
});

function addStack(options: HeldStackOptions = {}) {
  const name = options.name ?? 'ct';
  const stack = registerHeldImageStack({
    sliceCount: 16,
    size: SIZE,
    ...options,
    name,
  });

  stacks.push(stack);
  displaySetRegistry.add(name, {
    imageIds: stack.imageIds,
    volumeId: `appearance:${name}`,
  });

  return stack;
}

function createPane<T extends Pane = PlanarViewport>(
  viewportId = 'pane',
  type = ViewportType.PLANAR,
  defaultOptions = {}
): T {
  engine ??= new RenderingEngine('appearance');

  const element = document.createElement('div');

  element.style.cssText = `width:${PANE}px;height:${PANE}px;position:relative`;
  document.body.appendChild(element);
  elements.push(element);
  engine.enableElement({ viewportId, type, element, defaultOptions });

  return engine.getViewport<never>(viewportId);
}

function pixelsOf(viewport: Pane): Uint8ClampedArray {
  const canvas = viewport.getCanvas();
  const copy = document.createElement('canvas');

  copy.width = canvas.width;
  copy.height = canvas.height;

  const context2d = copy.getContext('2d');

  context2d.drawImage(canvas, 0, 0);

  return context2d.getImageData(0, 0, copy.width, copy.height).data;
}

/** The red, green and blue at a part of the width and the height of a pane. */
function colourAt(viewport: Pane, x = 0.5, y = 0.5): number[] {
  const { width, height } = viewport.getCanvas();
  const start = 4 * (Math.floor(height * y) * width + Math.floor(width * x));

  return [...pixelsOf(viewport).slice(start, start + 3)];
}

/** A short name for a picture: the same for the same pixels. */
function digestOf(viewport: Pane): string {
  const values = new Uint32Array(pixelsOf(viewport).buffer);
  const colours = new Set<number>();
  let hash = 0;
  let last: number | undefined;

  for (const value of values) {
    hash = (Math.imul(hash, 31) + value) | 0;
    if (value !== last) {
      colours.add(value);
      last = value;
    }
  }

  return `${hash} (${colours.size} colours)`;
}

/** The picture of a pane at rest: the CPU draws a sharper one after a while. */
async function pictureOf(viewport: Pane): Promise<string> {
  let picture = digestOf(viewport);

  for (let same = 0, tries = 0; same < 5 && tries < 60; tries++) {
    await wait(50);

    const next = digestOf(viewport);

    same = next === picture ? same + 1 : 0;
    picture = next;
  }

  return picture;
}

function mount(
  viewport: Pane,
  options: Record<string, unknown> = {},
  displaySetId = 'ct'
) {
  return viewport.setDisplaySets({ displaySetId, options } as never);
}

const appearanceEvents = (viewport: Pane) =>
  recordEvents(viewport.element, [DISPLAY_SET_APPEARANCE_CHANGED]);

const causesOf = ({ events }: ReturnType<typeof recordEvents>) =>
  events.map(({ detail }) => {
    const { cause, changedKeys } = detail as {
      cause: string;
      changedKeys: string[];
    };

    return `${cause}: ${changedKeys.join(', ')}`;
  });

/** A picture with hard steps, on which the interpolation shows. */
const steps = (slice: number, x: number, y: number) =>
  20 + ((x * 7 + y * 13 + slice * 29) % 200);

describe.each(BACKENDS)('A window that is not a number, %s', (backend) => {
  const options = { renderBackend: RenderBackends[backend] };
  const halves = (_slice: number, x: number) => (x < SIZE / 2 ? 60 : 200);
  const panes = [
    ['stack', {}],
    ['sagittal', { orientation: SAGITTAL }],
  ] as const;

  test.each(panes)('changes nothing on a pane (%s)', async (_name, view) => {
    addStack({ value: steps });

    const viewport = createPane();

    await mount(viewport, { ...options, ...view });

    const opened = await pictureOf(viewport);
    const events = appearanceEvents(viewport);

    for (const voiRange of [
      { lower: NaN, upper: NaN },
      { lower: 0, upper: NaN },
      { lower: -Infinity, upper: 100 },
      { upper: 100 } as Types.VOIRange,
    ]) {
      viewport.setDisplaySetAppearance('ct', { voiRange });
      expect(viewport.getDisplaySetAppearance('ct')).toEqual({});
    }

    expect(await pictureOf(viewport)).toBe(opened);
    expect(causesOf(events)).toEqual([]);

    // A window that was set stays too, and the other keys of a call apply.
    viewport.setDisplaySetAppearance('ct', {
      voiRange: { lower: 40, upper: 160 },
    });

    const windowed = await pictureOf(viewport);

    expect(windowed).not.toBe(opened);
    events.clear();
    viewport.setDisplaySetAppearance('ct', {
      voiRange: { lower: NaN, upper: NaN },
      invert: true,
    });
    expect(viewport.getDisplaySetAppearance('ct')).toEqual({
      voiRange: { lower: 40, upper: 160 },
      invert: true,
    });
    expect(causesOf(events)).toEqual(['edit: invert']);
    viewport.setDisplaySetAppearance('ct', { invert: undefined });
    expect(await pictureOf(viewport)).toBe(windowed);
  });

  test.each(panes)('is not mounted (%s)', async (_name, view) => {
    addStack({ value: halves });

    const viewport = createPane();

    await mount(viewport, {
      ...options,
      ...view,
      appearance: { voiRange: { lower: NaN, upper: NaN }, opacity: 0.5 },
    });
    await pictureOf(viewport);

    expect(viewport.getDisplaySetAppearance('ct')).toEqual({ opacity: 0.5 });
    expect(
      Object.values(viewport.getEffectiveDisplaySetAppearance('ct').voiRange)
    ).toEqual([expect.any(Number), expect.any(Number)]);
    expect(new Set(pixelsOf(viewport)).size).toBeGreaterThan(2);
  });

  test('leaves the window drag a window to start from', async () => {
    addStack({ value: halves });

    const viewport = createPane();

    await mount(viewport, options);
    addTool(WindowLevelTool);

    const group = ToolGroupManager.createToolGroup('window');

    group.addTool(WindowLevelTool.toolName);
    group.addViewport(viewport.id, engine.id);
    group.setToolActive(WindowLevelTool.toolName, {
      bindings: [{ mouseButton: ToolEnums.MouseBindings.Primary }],
    });
    viewport.setDisplaySetAppearance({ voiRange: { lower: NaN, upper: NaN } });
    mouseDrag(viewport.element, [100, 100], [140, 120], { steps: 4 });
    await pictureOf(viewport);

    const { lower, upper } = viewport.getDisplaySetAppearance('ct').voiRange;

    expect(Number.isFinite(lower) && Number.isFinite(upper)).toBe(true);
    expect(upper - lower).not.toBeCloseTo(255, 0);
    expect(colourAt(viewport, 0.25)).not.toEqual(colourAt(viewport, 0.75));
  });

  test('of an image leaves it the range of its pixels', async () => {
    addStack({
      value: halves,
      imageFields: () => ({
        windowCenter: NaN,
        windowWidth: NaN,
        minPixelValue: 60,
        maxPixelValue: 200,
      }),
    });

    const viewport = createPane();

    await mount(viewport, options);
    await pictureOf(viewport);
    expect(viewport.getEffectiveDisplaySetAppearance('ct').voiRange).toEqual({
      lower: 60,
      upper: 200,
    });
    expect(colourAt(viewport, 0.25)).toEqual([0, 0, 0]);
    expect(colourAt(viewport, 0.75)).toEqual([255, 255, 255]);
  });
});

test('A window that is not a number changes nothing in 3D', async () => {
  addStack({ value: steps });

  const viewport = createPane<VolumeViewport3D>('pane', ViewportType.VOLUME_3D);

  await mount(viewport, { appearance: { voiRange: { lower: 0, upper: NaN } } });

  const opened = await pictureOf(viewport);

  viewport.setDisplaySetAppearance('ct', {
    voiRange: { lower: NaN, upper: NaN },
  });
  expect(await pictureOf(viewport)).toBe(opened);
  expect(viewport.getDisplaySetAppearance('ct')).toEqual({});
});

describe.each(BACKENDS)('The first view of an image, %s', (backend) => {
  const options = { renderBackend: RenderBackends[backend] };
  // The grey names the column, and in the right half the row.
  const byColumn = (_slice: number, x: number) => 7 * x;
  const byRow = (_slice: number, _x: number, y: number) => 7 * y;
  const edge = 0.5 / PANE;

  /** The columns, or the rows, at the two edges of the pane. */
  function edgesOf(viewport: PlanarViewport, axis: 'x' | 'y') {
    return [edge, 1 - edge].map((part) => {
      const [red] =
        axis === 'x'
          ? colourAt(viewport, part, 0.5)
          : colourAt(viewport, 0.5, part);

      return Math.round(red / 7);
    });
  }

  const image = (size?: number) => () =>
    ({ rowPixelSpacing: size, columnPixelSpacing: size }) as Types.IImage;

  test.each([
    ['0.5 mm, the image says 1', 0.5, 1],
    ['0.5 mm, the image says nothing', 0.5, undefined],
    ['2 mm, the image says 1', 2, 1],
    ['2 mm, the image says nothing', 2, undefined],
    ['no spacing, the image says 0.5', undefined, 0.5],
    ['1 mm as the image', 1, 1],
  ])('shows all of it (%s)', async (_name, spacing, imageSpacing) => {
    addStack({
      value: byColumn,
      spacing: () => spacing,
      imageFields: image(imageSpacing),
    });
    addStack({
      name: 'rows',
      value: byRow,
      spacing: () => spacing,
      imageFields: image(imageSpacing),
    });

    const viewport = createPane();
    const size = spacing ?? 1;
    const checkFit = async () => {
      await pictureOf(viewport);
      expect(viewport.getZoom()).toBeCloseTo(1, 6);
      expect(viewport.canvasToWorld([0, 0])[0]).toBeCloseTo(-size / 2, 4);
      expect(viewport.canvasToWorld([PANE, PANE])[1]).toBeCloseTo(
        size * (SIZE - 0.5),
        4
      );
    };

    await mount(viewport, options);
    await checkFit();
    expect(edgesOf(viewport, 'x')).toEqual([0, SIZE - 1]);
    // What a measurement reads does not change with the fit.
    expect(viewport.getImageData().spacing.slice(0, 2)).toEqual([size, size]);
    expect(viewport.getImageData().hasPixelSpacing).toBe(spacing !== undefined);

    viewport.setZoom(3);
    viewport.resetViewState();
    await checkFit();
    expect(edgesOf(viewport, 'x')).toEqual([0, SIZE - 1]);

    await mount(viewport, options, 'rows');
    await checkFit();
    expect(edgesOf(viewport, 'y')).toEqual([0, SIZE - 1]);
  });

  test('keeps the shape of pixels that are not square', async () => {
    addStack({
      value: byColumn,
      spacing: () => [1, 2],
      imageFields: image(1),
    });

    const viewport = createPane();

    await mount(viewport, options);
    await pictureOf(viewport);
    // 64 mm by 32 mm in a square pane: the full width, half of the height.
    expect(edgesOf(viewport, 'x')).toEqual([0, SIZE - 1]);
    expect(
      [0.24, 0.26, 0.74, 0.76].map((y) => colourAt(viewport, 0.9, y)[0] > 0)
    ).toEqual([false, true, true, false]);
  });

  test('fits the image on display while the next one loads', async () => {
    const stack = addStack({
      value: byColumn,
      spacing: (slice) => (slice ? 2 : 0.5),
      imageFields: image(1),
    });

    stack.hold(1);

    const viewport = createPane();

    await mount(viewport, options);

    const opened = await pictureOf(viewport);

    void viewport.setImageIdIndex(1);
    await wait(100);
    viewport.resetViewState();
    expect(await pictureOf(viewport)).toBe(opened);
    expect(viewport.getCurrentImageId()).toBe(stack.imageIds[0]);
    stack.release(1);
    await expect
      .poll(() => viewport.getCurrentImageId())
      .toBe(stack.imageIds[1]);
    await pictureOf(viewport);
    expect(edgesOf(viewport, 'x')).toEqual([0, SIZE - 1]);
    expect(viewport.getZoom()).toBeCloseTo(1, 6);
  });

  test('stays the same when the user calibrates the image', async () => {
    const { imageIds } = addStack({
      value: byColumn,
      spacing: () => 0.5,
      imageFields: image(1),
    });
    const viewport = createPane();

    await mount(viewport, options);

    const opened = await pictureOf(viewport);

    metaData.addProvider(
      utilities.calibratedPixelSpacingMetadataProvider.get as never
    );
    toolUtilities.calibrateImageSpacing(imageIds[0], engine, 2);
    viewport.resetViewState();
    expect(await pictureOf(viewport)).toBe(opened);
    expect(viewport.getImageData().calibration.scale).toBe(2);
    expect(viewport.getImageData().hasPixelSpacing).toBe(true);
  });
});

describe('A reset of the look of a slice', () => {
  const panes = {
    'GPU stack': {},
    'CPU stack': {},
    'GPU sagittal, 3D texture': { textureMode: '3d' },
    'GPU sagittal, CPU slice': {},
    'CPU sagittal': {},
  };
  const resets: Array<[string, (viewport: PlanarViewport) => void]> = [
    ['resetDisplaySetAppearance', (pane) => pane.resetDisplaySetAppearance()],
    [
      'the key alone',
      (pane) =>
        pane.resetDisplaySetAppearance(undefined, ['interpolationType']),
    ],
    [
      'a key given as undefined',
      (pane) => pane.setDisplaySetAppearance({ interpolationType: undefined }),
    ],
    ['reset', (pane) => pane.reset()],
  ];

  test.each(
    Object.entries(panes).flatMap(([name, options]) =>
      resets.map(([reset, act]) => [name, reset, options, act] as const)
    )
  )('brings back the picture (%s, %s)', async (name, _reset, options, act) => {
    addStack({ value: steps });

    const viewport = createPane('pane', ViewportType.PLANAR, {
      orientation: name.includes('sagittal') ? SAGITTAL : undefined,
    });

    await mount(viewport, {
      renderBackend: RenderBackends[name.slice(0, 3) as 'GPU' | 'CPU'],
      ...options,
    });

    const opened = await pictureOf(viewport);
    const events = appearanceEvents(viewport);

    viewport.setDisplaySetAppearance({ interpolationType: NEAREST });
    expect(await pictureOf(viewport)).not.toBe(opened);
    act(viewport);
    expect(viewport.getDisplaySetAppearance()).toEqual({});
    expect(await pictureOf(viewport)).toBe(opened);
    expect(causesOf(events)).toEqual([
      'edit: interpolationType',
      expect.stringMatching(/^(edit|reset): interpolationType$/),
    ]);
  });

  test('smooths a CPU slice again while the view moves', async () => {
    addStack({ value: steps });

    const viewport = createPane();
    // At rest a slice is sampled for the screen. Before that the canvas
    // enlarges it, smooth or in blocks.
    const movingPicture = async () => {
      await pictureOf(viewport);

      const { element } = viewport;
      const drawn = new Promise<string>((resolve) =>
        element.addEventListener(
          Events.IMAGE_RENDERED,
          () => resolve(digestOf(viewport)),
          { once: true }
        )
      );

      viewport.setZoom(1.7);

      const picture = await drawn;

      viewport.resetViewState();

      return picture;
    };

    await mount(viewport, {
      renderBackend: RenderBackends.CPU,
      orientation: AXIAL,
    });

    const smooth = await movingPicture();

    viewport.setDisplaySetAppearance({ interpolationType: NEAREST });
    expect(await movingPicture()).not.toBe(smooth);
    viewport.resetDisplaySetAppearance();
    expect(await movingPicture()).toBe(smooth);
  });

  test.each([
    ['3D texture', { textureMode: '3d' }],
    ['CPU slice', {}],
    ['slab', { textureMode: '3d', appearance: { slabThickness: 6 } }],
  ])('leaves a mask its hard edges (%s)', async (name, options) => {
    const { imageIds } = addStack({ value: steps });
    const viewport = createPane();

    await mount(viewport, {
      renderBackend: RenderBackends.GPU,
      orientation: SAGITTAL,
      ...options,
    });
    context.forViewport(viewport).setDefaultStyle('Labelmap', {
      renderOutline: false,
      renderFill: true,
      fillAlpha: 1,
    });

    const images = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);

    images.forEach(({ voxelManager }) => {
      for (let y = 8; y < 21; y++) {
        for (let x = 0; x < SIZE; x++) {
          voxelManager.setAtIndex(y * SIZE + x, 1);
        }
      }
    });
    segmentation.addSegmentations([
      {
        segmentationId: 'mask',
        segments: { 1: { color: [255, 0, 0] } },
        representation: {
          type: ToolEnums.SegmentationRepresentations.Labelmap,
          data: {
            imageIds: images.map(({ imageId }) => imageId),
            referencedImageIds: imageIds,
          },
        },
      },
    ] as never);

    const maskEntry = () =>
      viewport.getActors().find((entry) => entry.representationUID);

    await expect.poll(() => maskEntry()?.displaySetId).toBeTruthy();

    const { actor, displaySetId } = maskEntry();
    const interpolation = () =>
      (actor as Types.ImageActor).getProperty().getInterpolationType();

    if (name === 'slab') {
      // The mask is then drawn from a 3D texture of its own.
      viewport.setDisplaySetAppearance(displaySetId, { slabThickness: 6 });
      await expect
        .poll(() => viewport.getRenderPlan()[1].reslice)
        .toBe('texture3d');
    }

    const masked = await pictureOf(viewport);

    expect(interpolation()).toBe(NEAREST);
    viewport.setDisplaySetAppearance(displaySetId, { visible: false });
    expect(await pictureOf(viewport)).not.toBe(masked);
    viewport.resetDisplaySetAppearance(displaySetId, ['visible']);
    viewport.setDisplaySetAppearance('ct', { interpolationType: NEAREST });
    viewport.resetDisplaySetAppearance('ct', ['interpolationType']);
    expect(await pictureOf(viewport)).toBe(masked);
    expect(interpolation()).toBe(NEAREST);
  });
});

describe('A reset of the look in 3D', () => {
  async function mountVolume(options = {}) {
    addStack({ value: steps });

    const viewport = createPane<VolumeViewport3D>(
      'pane',
      ViewportType.VOLUME_3D
    );

    await mount(viewport, options);

    return viewport;
  }

  const mapperOf = (viewport: VolumeViewport3D) =>
    (viewport.getActors()[0].actor as Types.VolumeActor).getMapper() as {
      getSampleDistance?(): number;
    };

  test.each([
    ['the interpolation', { interpolationType: NEAREST }],
    ['the sample distance', { sampleDistanceMultiplier: 8 }],
    [
      'a preset with both',
      {
        preset: 'CT-Bone',
        interpolationType: NEAREST,
        sampleDistanceMultiplier: 8,
      },
    ],
  ])('brings back the picture (%s)', async (_name, appearance) => {
    const viewport = await mountVolume();
    const keys = Object.keys(appearance) as (keyof typeof appearance)[];

    // Every sample along a ray counts in a translucent picture.
    viewport.setDisplaySetAppearance({ opacity: 0.03 });

    const opened = await pictureOf(viewport);
    const distance = mapperOf(viewport).getSampleDistance();

    viewport.setDisplaySetAppearance(appearance);
    expect(await pictureOf(viewport)).not.toBe(opened);
    viewport.resetDisplaySetAppearance('ct', keys);
    expect(await pictureOf(viewport)).toBe(opened);
    expect(mapperOf(viewport).getSampleDistance()).toBe(distance);

    viewport.setDisplaySetAppearance(appearance);
    viewport.setDisplaySetAppearance(
      Object.fromEntries(keys.map((key) => [key, undefined]))
    );
    expect(await pictureOf(viewport)).toBe(opened);
  });

  test('brings back the look of the data for a look of the mount', async () => {
    const plain = await mountVolume();
    const opened = await pictureOf(plain);
    const viewport = createPane<VolumeViewport3D>(
      'other',
      ViewportType.VOLUME_3D
    );

    await mount(viewport, {
      appearance: { interpolationType: NEAREST, sampleDistanceMultiplier: 8 },
    });
    expect(await pictureOf(viewport)).not.toBe(opened);
    viewport.resetDisplaySetAppearance();
    expect(await pictureOf(viewport)).toBe(opened);
  });

  test('keeps a sample distance that the application gave the mapper', async () => {
    const viewport = await mountVolume();
    const mapper = mapperOf(viewport) as {
      getSampleDistance(): number;
      setSampleDistance(distance: number): void;
    };

    mapper.setSampleDistance(3);
    viewport.setDisplaySetAppearance({ voiRange: { lower: 0, upper: 90 } });
    viewport.resetDisplaySetAppearance();
    expect(mapper.getSampleDistance()).toBe(3);
  });

  const box = [
    [0, 0, 0],
    [20, 0, 0],
    [0, 20, 0],
    [0, 0, 20],
  ];
  const faces = [
    [0, 2, 1],
    [0, 1, 3],
    [0, 3, 2],
    [1, 2, 3],
  ];

  /** Gives the id of the geometry, and of its display set. */
  async function addGeometry(kind: 'surface' | 'mesh'): Promise<string> {
    const obj = [
      ...box.map((point) => `v ${point.join(' ')}`),
      ...faces.map((face) => `f ${face.map((i) => i + 1).join(' ')}`),
      '',
    ].join('\n');
    const id =
      kind === 'mesh'
        ? `mesh:${URL.createObjectURL(new Blob([obj]))}`
        : 'surface';

    geometryIds.push(id);

    if (kind === 'mesh') {
      await geometryLoader.loadAndCacheGeometry(id, {
        type: GeometryType.MESH,
        geometryData: { id, color: [255, 0, 0], format: MeshType.OBJ },
      } as never);
    } else {
      geometryLoader.createAndCacheGeometry(id, {
        type: GeometryType.SURFACE,
        geometryData: {
          id,
          color: [255, 0, 0],
          frameOfReferenceUID: 'held-frame',
          points: box.flat(),
          polys: faces.flatMap((face) => [3, ...face]),
          segmentIndex: 1,
        },
      } as never);
    }

    return id;
  }

  const propertyOf = (viewport: VolumeViewport3D) =>
    (viewport.getActors()[0].actor as Types.Actor).getProperty() as {
      getColor(): number[];
      getOpacity(): number;
      setColor(...color: number[]): void;
    };

  test.each(['surface', 'mesh'] as const)(
    'brings back the colour and the opacity of a %s',
    async (kind) => {
      const id = await addGeometry(kind);

      const viewport = createPane<VolumeViewport3D>(
        'pane',
        ViewportType.VOLUME_3D
      );

      await mount(viewport, undefined, id);

      const opened = await pictureOf(viewport);
      const events = appearanceEvents(viewport);

      expect(propertyOf(viewport).getColor()).toEqual([1, 0, 0]);
      viewport.setDisplaySetAppearance(id, { color: [0, 0, 255] });
      viewport.setDisplaySetAppearance(id, { color: [0, 255, 0] });
      viewport.setDisplaySetAppearance(id, { opacity: 0.4 });
      expect(await pictureOf(viewport)).not.toBe(opened);
      viewport.setDisplaySetAppearance(id, { color: undefined });
      expect(propertyOf(viewport).getColor()).toEqual([1, 0, 0]);
      expect(propertyOf(viewport).getOpacity()).toBeCloseTo(0.4, 6);
      viewport.resetDisplaySetAppearance(id);
      expect(propertyOf(viewport).getOpacity()).toBe(1);
      expect(await pictureOf(viewport)).toBe(opened);
      expect(causesOf(events)).toEqual([
        'edit: color',
        'edit: color',
        'edit: opacity',
        'edit: color',
        'reset: opacity',
      ]);
    }
  );

  test('gives a surface that opened with a look its own colour', async () => {
    await addGeometry('surface');

    const viewport = createPane<VolumeViewport3D>(
      'pane',
      ViewportType.VOLUME_3D
    );

    await mount(
      viewport,
      { appearance: { color: [0, 0, 255], opacity: 0.5 } },
      'surface'
    );
    expect(propertyOf(viewport).getColor()).toEqual([0, 0, 1]);
    viewport.resetDisplaySetAppearance('surface');
    expect(propertyOf(viewport).getColor()).toEqual([1, 0, 0]);
    expect(propertyOf(viewport).getOpacity()).toBe(1);
  });

  test('keeps a colour that the application gave the actor', async () => {
    await addGeometry('surface');

    const viewport = createPane<VolumeViewport3D>(
      'pane',
      ViewportType.VOLUME_3D
    );

    await mount(viewport, undefined, 'surface');
    propertyOf(viewport).setColor(0, 1, 1);
    viewport.setDisplaySetAppearance('surface', { opacity: 0.5 });
    viewport.resetDisplaySetAppearance('surface');
    expect(propertyOf(viewport).getColor()).toEqual([0, 1, 1]);
    viewport.setDisplaySetAppearance('surface', { color: [0, 0, 255] });
    viewport.resetDisplaySetAppearance('surface');
    expect(propertyOf(viewport).getColor()).toEqual([0, 1, 1]);
  });

  test('of a mesh in one pane leaves the look that another gave it', async () => {
    const mesh = await addGeometry('mesh');

    const [left, right] = ['left', 'right'].map((id) =>
      createPane<VolumeViewport3D>(id, ViewportType.VOLUME_3D)
    );

    await mount(left, undefined, mesh);
    await mount(right, undefined, mesh);
    left.setDisplaySetAppearance(mesh, { color: [0, 0, 255] });
    // The panes share the actor. A change of another key is no reset.
    right.setDisplaySetAppearance(mesh, { opacity: 0.5 });
    right.resetDisplaySetAppearance(mesh);
    expect(propertyOf(left).getColor()).toEqual([0, 0, 1]);
    left.resetDisplaySetAppearance(mesh);
    expect(propertyOf(left).getColor()).toEqual([1, 0, 0]);
  });
});

describe.each(BACKENDS)('A stack of grey and colour images, %s', (backend) => {
  const options = { renderBackend: RenderBackends[backend] };
  const RGB: Types.RGB = [200, 80, 40];

  function addMixedStack() {
    return addStack({
      sliceCount: 3,
      pixelType: Int16Array,
      value: () => 300,
      colour: (slice) => (slice === 1 ? RGB : undefined),
      imageFields: (slice) =>
        slice === 1
          ? { windowCenter: undefined, windowWidth: undefined }
          : { windowCenter: 500, windowWidth: 1000, maxPixelValue: 1000 },
    });
  }

  async function goTo(viewport: PlanarViewport, index: number) {
    await viewport.setImageIdIndex(index);
    await pictureOf(viewport);

    return colourAt(viewport);
  }

  test.each([
    ['a grey one', 0],
    ['the colour one', 1],
  ])('draws each as it is, opened on %s', async (_name, start) => {
    addMixedStack();

    const viewport = createPane();

    await mount(viewport, { ...options, initialImageIdIndex: start });
    await pictureOf(viewport);

    const events = appearanceEvents(viewport);
    const grey = expect.arrayContaining([expect.any(Number)]);

    expect(colourAt(viewport)).toEqual(start ? RGB : grey);
    expect(await goTo(viewport, 1)).toEqual(RGB);

    const [red, green, blue] = await goTo(viewport, 2);

    expect([green, blue]).toEqual([red, red]);
    expect(Math.abs(red - 77)).toBeLessThanOrEqual(1);
    expect(await goTo(viewport, 1)).toEqual(RGB);
    expect(await goTo(viewport, 0)).toEqual([red, red, red]);
    // The window of the grey image is news each time it comes.
    expect(new Set(causesOf(events))).toEqual(new Set(['default: voiRange']));
  });

  test.each([
    ['a colormap', { colormap: { name: 'hsv' } }],
    ['a threshold', { colormap: { threshold: 250 } }],
    ['an invert', { invert: true }],
  ])('draws a colour image as if opened on it (%s)', async (_name, look) => {
    addMixedStack();

    const opened = createPane('opened');
    const scrolled = createPane('scrolled');

    await mount(opened, {
      ...options,
      initialImageIdIndex: 1,
      appearance: look,
    });
    await mount(scrolled, { ...options, appearance: look });

    const grey = await pictureOf(scrolled);

    await goTo(scrolled, 1);
    expect(await pictureOf(scrolled)).toBe(await pictureOf(opened));
    await goTo(scrolled, 0);
    expect(await pictureOf(scrolled)).toBe(grey);
  });

  test('gives a colour image its colours back after a window', async () => {
    addMixedStack();

    const viewport = createPane();

    await mount(viewport, { ...options, initialImageIdIndex: 1 });
    viewport.setDisplaySetAppearance({ voiRange: { lower: 0, upper: 1000 } });
    await pictureOf(viewport);
    expect(colourAt(viewport)).not.toEqual(RGB);
    viewport.resetDisplaySetAppearance();
    await pictureOf(viewport);
    expect(colourAt(viewport)).toEqual(RGB);
  });
});

describe('A 3D view that gets only a direction', () => {
  const normal: Types.Point3 = [-1, 0, 0];
  const viewUp: Types.Point3 = [0, 0, 1];
  // Not the same from any two sides, so that a picture tells the side.
  const lopsided = (slice: number, x: number, y: number) =>
    x < 12 && y < 20 && slice < 8 ? 250 : x + y + slice;

  async function mountVolume(defaultOptions = {}) {
    addStack({ value: lopsided });

    const viewport = createPane<VolumeViewport3D>(
      'pane',
      ViewportType.VOLUME_3D,
      { orientation: AXIAL, ...defaultOptions }
    );

    await mount(viewport, { appearance: { voiRange: FULL } });
    await pictureOf(viewport);

    return viewport;
  }

  const distanceOf = ({ position, focalPoint }: Types.ICamera) =>
    Math.hypot(...position.map((value, axis) => value - focalPoint[axis]));

  const ways: Array<
    [string, (viewport: VolumeViewport3D, camera: object) => void]
  > = [
    [
      'setViewFraming with a camera',
      (viewport, camera) => viewport.setViewFraming({ camera } as never),
    ],
    [
      'setViewFraming with its keys',
      (viewport, camera) => viewport.setViewFraming(camera),
    ],
    ['setViewState', (viewport, camera) => viewport.setViewState(camera)],
  ];

  test.each(
    [true, false].flatMap((parallelProjection) =>
      ways.map(
        ([name, turn]) =>
          [
            name,
            parallelProjection ? 'parallel' : 'perspective',
            parallelProjection,
            turn,
          ] as const
      )
    )
  )(
    'turns about its focal point (%s, %s)',
    async (_name, _projection, parallelProjection, turn) => {
      const viewport = await mountVolume({ parallelProjection });
      const before = viewport.getViewState();
      const events = recordEvents(viewport.element, [CAMERA_MODIFIED]);

      turn(viewport, { viewPlaneNormal: normal, viewUp });

      const after = viewport.getViewState();

      expect(events.events.map(({ detail }) => detail)).toEqual([
        expect.objectContaining({ cause: 'view' }),
      ]);
      after.viewPlaneNormal.forEach((value, axis) =>
        expect(value).toBeCloseTo(normal[axis], 6)
      );
      after.focalPoint.forEach((value, axis) =>
        expect(value).toBeCloseTo(before.focalPoint[axis], 6)
      );
      expect(after.viewUp).toEqual(viewUp);
      expect(distanceOf(after)).toBeCloseTo(distanceOf(before), 6);
      expect(after.parallelScale).toBeCloseTo(before.parallelScale, 6);

      const [x, y] = viewport.worldToCanvas(after.focalPoint);

      expect([x, y]).toEqual([
        expect.closeTo(PANE / 2, 3),
        expect.closeTo(PANE / 2, 3),
      ]);

      // The picture is that of the same view by a reference.
      const turned = await pictureOf(viewport);

      viewport.setViewState(before);
      expect(await pictureOf(viewport)).not.toBe(turned);
      viewport.setViewReference({
        viewPlaneNormal: normal,
        viewUp,
      } as Types.ViewReference);
      expect(await pictureOf(viewport)).toBe(turned);
    }
  );

  test.each(ways)('takes a view up in its plane (%s)', async (_name, turn) => {
    const viewport = await mountVolume();
    const { viewUp: up } = viewport.getViewState();

    // Along the view up of now, which gives no direction there.
    turn(viewport, { viewPlaneNormal: [...up] });

    const camera = viewport.getViewState();
    const dot = camera.viewUp.reduce(
      (sum, value, axis) => sum + value * camera.viewPlaneNormal[axis],
      0
    );

    expect(dot).toBeCloseTo(0, 6);
    expect(Math.hypot(...camera.viewUp)).toBeCloseTo(1, 6);
    await pictureOf(viewport);
    expect(new Set(pixelsOf(viewport)).size).toBeGreaterThan(10);
  });

  test('takes a zoom and a point with it', async () => {
    const viewport = await mountVolume();
    const focalPoint: Types.Point3 = [10, 12, 5];

    viewport.setViewFraming({
      camera: { viewPlaneNormal: [-3, 0, 0], viewUp, focalPoint },
      zoom: 2,
    } as never);
    expect(viewport.getZoom()).toBeCloseTo(2, 6);
    viewport
      .getViewState()
      .focalPoint.forEach((value, axis) =>
        expect(value).toBeCloseTo(focalPoint[axis], 6)
      );
    viewport
      .getViewState()
      .viewPlaneNormal.forEach((value, axis) =>
        expect(value).toBeCloseTo(normal[axis], 6)
      );
    // The zoom counts against the fit from the new side.
    viewport.setViewFraming({
      viewPlaneNormal: [0, 0, 1],
      viewUp: [0, 1, 0],
      zoom: 1,
    } as never);
    expect(viewport.getZoom()).toBeCloseTo(1, 6);
  });

  test('keeps the view for three zeros, and a whole camera as it is', async () => {
    const viewport = await mountVolume();
    const opened = await pictureOf(viewport);
    const framing = viewport.getViewFraming();

    ways.forEach(([, turn]) => turn(viewport, { viewPlaneNormal: [0, 0, 0] }));
    expect(await pictureOf(viewport)).toBe(opened);
    viewport.setViewState({ viewPlaneNormal: normal, viewUp });
    viewport.setViewFraming(framing);
    expect(await pictureOf(viewport)).toBe(opened);
  });
});

describe('A scroll of a volume whose texture is reduced', () => {
  // The memory presets do not count for a software rasterizer.
  beforeEach(() => {
    const { prototype } = WebGL2RenderingContext;
    const { getParameter } = prototype;

    vi.spyOn(prototype, 'getParameter').mockImplementation(function (
      this: WebGL2RenderingContext,
      name
    ) {
      return name === 0x9246 || name === this.RENDERER
        ? 'ANGLE (Vitest, emulated desktop GPU)'
        : getParameter.call(this, name);
    });
    resetRenderingCapabilities();

    return () => {
      vi.restoreAllMocks();
      resetRenderingCapabilities();
    };
  });

  const COUNT = 12;
  const EDGE = 300;
  const windowOf = (slice: number) => ({
    windowCenter: 100 + 5 * slice,
    windowWidth: 200 + 10 * slice,
  });

  async function mountFrames(options = {}) {
    setLossyDownsampling({ final: true });
    setGpuSettingsPreset('low');
    // Hard edges, so that a frame differs from the reduced texture.
    addStack({
      modality: 'MR',
      sliceCount: COUNT,
      size: EDGE,
      value: (slice, x) => (x % 2 ? 20 + 15 * slice : 0),
      imageFields: windowOf,
    });

    const viewport = createPane();

    await mount(viewport, {
      renderBackend: RenderBackends.GPU,
      orientation: AXIAL,
      textureMode: '3d',
      ...options,
    });
    await expect
      .poll(() => viewport.getActors().filter(({ actor }) => actor).length)
      .toBe(2);
    await pictureOf(viewport);

    return viewport;
  }

  const frameActor = (viewport: PlanarViewport) =>
    viewport.getActors()[1].actor as Types.ImageActor;

  test('reports no change of a window that did not change', async () => {
    const viewport = await mountFrames();
    const { voiRange } = viewport.getEffectiveDisplaySetAppearance('ct');
    const appearance = appearanceEvents(viewport);
    const images = recordEvents(viewport.element, [NEW_IMAGE]);
    const pictures = new Set([await pictureOf(viewport)]);

    for (let step = 1; step <= 4; step++) {
      await viewport.scroll(1);
      pictures.add(await pictureOf(viewport));
      expect(frameActor(viewport).getVisibility()).toBe(true);
      expect(viewport.getEffectiveDisplaySetAppearance('ct').voiRange).toEqual(
        voiRange
      );
    }

    expect(causesOf(appearance)).toEqual([]);
    // The scroll itself is told once for each step, and seen.
    expect(
      images.events.map(({ detail }) => (detail as { cause: string }).cause)
    ).toEqual(Array(4).fill('navigation'));
    expect(pictures.size).toBe(5);
  });

  test('reports a window that the user sets, and its reset', async () => {
    const viewport = await mountFrames();
    const events = appearanceEvents(viewport);
    const opened = await pictureOf(viewport);

    viewport.setDisplaySetAppearance({ voiRange: { lower: 0, upper: 60 } });
    expect(await pictureOf(viewport)).not.toBe(opened);
    await viewport.scroll(1);
    await pictureOf(viewport);
    expect(
      frameActor(viewport).getProperty().getRGBTransferFunction(0).getRange()
    ).toEqual([0, 60]);
    await viewport.scroll(-1);
    viewport.resetDisplaySetAppearance();
    expect(await pictureOf(viewport)).toBe(opened);
    expect(causesOf(events)).toEqual(['edit: voiRange', 'reset: voiRange']);
  });

  test('still reports the window of each image of a stack', async () => {
    addStack({ sliceCount: COUNT, imageFields: windowOf });

    const viewport = createPane();

    await mount(viewport, { renderBackend: RenderBackends.GPU });

    const events = appearanceEvents(viewport);

    for (const index of [1, 2]) {
      await viewport.setImageIdIndex(index);
    }

    expect(causesOf(events)).toEqual([
      'default: voiRange',
      'default: voiRange',
    ]);
  });
});
