import { afterEach, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums as Core,
  imageLoader,
  metaData,
  utilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  annotation,
  Enums,
  LivewireContourTool,
  utilities as toolsUtilities,
  WindowLevelTool,
} from '@cornerstonejs/tools';
import {
  cornerstoneNiftiImageLoader,
  createNiftiImageIdsAndCacheMetadata,
} from '../../packages/nifti-volume-loader/src';
import { niftiFile } from '../../packages/nifti-volume-loader/test/niftiFile';
import {
  mouseClick,
  mouseDrag,
  mouseMove,
  renderAndWait,
  setupTools,
  type ToolsContext,
} from './harness';
import { addPart10File, initPart10, PART10_SIZE } from './harness/part10Series';

// Real files, panes and mouse events on volumes whose voxels are fractions or
// colours.

const PANE = 256;
const { AXIAL, CORONAL, SAGITTAL } = Core.OrientationAxis;
let ctx: ToolsContext;
let undo: (() => void)[] = [];

afterEach(() => {
  ctx?.cleanup();
  ctx = undefined;
  undo.forEach((run) => run());
  undo = [];
});

async function open(tool?: { toolName: string }) {
  ctx = await setupTools({
    tools: tool ? [tool] : [],
    viewport: { skipDisplaySets: true, width: PANE, height: PANE },
  });
  if (tool) {
    ctx.toolGroup.setToolActive(tool.toolName, {
      bindings: [{ mouseButton: Enums.MouseBindings.Primary }],
    });
  }
  return ctx.viewport as PlanarViewport;
}

async function showWholeVolume(viewport: PlanarViewport) {
  await viewport.ensureVolume();
  const [volume] = cache.getVolumes();
  await expect.poll(() => volume.loadStatus.loaded).toBe(true);
  await renderAndWait(ctx.element, viewport);
}

function colourAt(viewport: PlanarViewport, world: Types.Point3) {
  const canvas = viewport.getCanvas();
  const [x, y] = viewport
    .worldToCanvas(world)
    .map((value) => Math.round((value * canvas.width) / PANE));
  return Array.from(
    canvas.getContext('2d').getImageData(x, y, 1, 1).data
  ).slice(0, 3);
}

const greyAt = (viewport: PlanarViewport, world: Types.Point3) =>
  colourAt(viewport, world)[0];

/** Registers the loader and gives the image ids of a file at a URL of its own. */
async function addNifti(file: Parameters<typeof niftiFile>[0]) {
  imageLoader.registerImageLoader('nifti', cornerstoneNiftiImageLoader);
  const url = URL.createObjectURL(new Blob([niftiFile(file)]));
  undo.push(() => URL.revokeObjectURL(url));

  return createNiftiImageIdsAndCacheMetadata({ url });
}

const DEPTH = 16;
const MAPS = {
  // 0.4 to 0.9, as a tool saves a fraction map.
  'a fraction map in INT16': {
    file: { type: 'INT16', slope: 0.01, inter: -2 },
    raw: (k: number) => 240 + Math.round((50 * k) / (DEPTH - 1)),
    voiRange: { lower: 0, upper: 1 },
    grey: (k: number) => 0.4 + (0.5 * k) / (DEPTH - 1),
  },
  'UINT16 above 32767': {
    file: { type: 'UINT16' },
    raw: (k: number) => 40000 + 1000 * k,
    voiRange: { lower: 30000, upper: 60000 },
    grey: (k: number) => (10000 + 1000 * k) / 30000,
  },
  FLOAT64: {
    file: { type: 'FLOAT64' },
    raw: (k: number) => k / DEPTH,
    voiRange: { lower: 0, upper: 1 },
    grey: (k: number) => k / DEPTH,
  },
};

test.each(
  Object.keys(MAPS).flatMap((name) =>
    [Core.RenderBackends.GPU, Core.RenderBackends.CPU].flatMap((backend) =>
      ['3d', '2d'].map((textureMode) => ({ name, backend, textureMode }))
    )
  )
)(
  'a sagittal pane shows the greys of $name ($backend, $textureMode)',
  async ({ name, backend, textureMode }) => {
    const { file, raw, voiRange, grey } = MAPS[name];
    const viewport = await open();
    const imageIds = await addNifti({
      ...file,
      dims: [32, 32, DEPTH],
      raw: (i: number) => raw(Math.floor(i / 1024)),
    });
    displaySetRegistry.add('map', { imageIds });
    await viewport.setDisplaySets({
      displaySetId: 'map',
      options: {
        orientation: SAGITTAL,
        renderBackend: backend,
        textureMode: textureMode as '2d' | '3d',
      },
    });
    viewport.setDisplaySetAppearance('map', { voiRange });
    await showWholeVolume(viewport);

    for (const k of [1, 5, 8, 11, 14]) {
      const shown = greyAt(viewport, [-16, -16, k]) / 255;
      expect(Math.abs(shown - grey(k)), `slice ${k}: ${shown}`).toBeLessThan(
        0.05
      );
    }
  }
);

const PHASES = 3;
/** The grey of a voxel of slice k in the volume t of a 4D file. */
const phaseGrey = (k: number, t: number) => 70 * t + 4 * k + 10;
const RENDER_PATHS = [
  { renderBackend: Core.RenderBackends.GPU, textureMode: '3d' as const },
  { renderBackend: Core.RenderBackends.GPU, textureMode: '2d' as const },
  { renderBackend: Core.RenderBackends.CPU },
];

const addPhases = () =>
  addNifti({
    type: 'INT16',
    dims: [32, 32, DEPTH, PHASES],
    raw: (i: number) => {
      const frame = Math.floor(i / 1024);
      return phaseGrey(frame % DEPTH, Math.floor(frame / DEPTH));
    },
  });

test.each(
  RENDER_PATHS.flatMap((path) =>
    [SAGITTAL, AXIAL].map((orientation) => ({ ...path, orientation }))
  )
)(
  'a pane shows each volume of a 4D file ($renderBackend, $textureMode, $orientation)',
  async ({ orientation, ...path }) => {
    const viewport = await open();
    const imageIds = await addPhases();
    displaySetRegistry.add('phases', {
      imageIds,
      volumeId: 'cornerstoneStreamingDynamicImageVolume:phases',
    });
    await viewport.setDisplaySets({
      displaySetId: 'phases',
      options: { ...path, orientation },
    });
    viewport.setDisplaySetAppearance('phases', {
      voiRange: { lower: 0, upper: 255 },
    });
    await showWholeVolume(viewport);
    const volume = cache.getVolumes()[0] as Types.IDynamicImageVolume;
    const [, , shownK] = viewport.getViewReference().cameraFocalPoint;
    const slices = orientation === SAGITTAL ? [1, 8, 14] : [Math.round(shownK)];
    const expectGreys = (t: number) =>
      expect
        .poll(() =>
          slices.map((k) =>
            Math.abs(greyAt(viewport, [-16, -16, k]) - phaseGrey(k, t)) < 3
              ? 'right'
              : greyAt(viewport, [-16, -16, k])
          )
        )
        .toEqual(slices.map(() => 'right'));

    expect(imageIds).toHaveLength(DEPTH * PHASES);
    expect(volume.dimensions).toEqual([32, 32, DEPTH]);
    expect(volume.numDimensionGroups).toBe(PHASES);
    await expectGreys(0);

    // The pane takes a volume of its own, and then follows the shared one.
    viewport.setViewState({ dimensionGroupNumber: 3 });
    await expectGreys(2);
    viewport.setViewState({ dimensionGroupNumber: undefined });
    volume.dimensionGroupNumber = 2;
    await expectGreys(1);

    // A time curve of a voxel.
    expect(
      toolsUtilities.dynamicVolume.getDataInTime(volume, {
        worldCoordinate: [-16, -16, 5],
      })
    ).toEqual([0, 1, 2].map((t) => phaseGrey(5, t)));
  }
);

test('a stack goes through the volumes of a 4D file one after the other', async () => {
  const viewport = await open();
  const imageIds = await addPhases();
  displaySetRegistry.add('phases', { imageIds });
  await viewport.setDisplaySets({ displaySetId: 'phases' });
  viewport.setDisplaySetAppearance('phases', {
    voiRange: { lower: 0, upper: 255 },
  });

  for (const [k, t] of [
    [3, 0],
    [3, 2],
    [15, 1],
  ]) {
    await viewport.setImageIdIndex(t * DEPTH + k);
    await expect
      .poll(() => Math.abs(greyAt(viewport, [-16, -16, k]) - phaseGrey(k, t)))
      .toBeLessThan(3);
    expect(viewport.getViewReference().dimensionGroupNumber).toBe(t + 1);
  }
});

test('a pane refuses a 4D file without the 4D scheme, and shows one volume of it', async () => {
  const viewport = await open();
  const imageIds = await addPhases();
  const { imageIdGroups } = utilities.splitImageIdsBy4DTags(imageIds);
  const options = { orientation: SAGITTAL };
  displaySetRegistry.add('phases', { imageIds });
  displaySetRegistry.add('one', { imageIds: imageIdGroups[1] });

  await expect(
    viewport.setDisplaySets({ displaySetId: 'phases', options })
  ).rejects.toThrow('are 3 dimension groups of a 4D series');
  expect(viewport.getDisplaySets()).toEqual([]);
  expect(cache.getVolumes()).toEqual([]);

  await viewport.setDisplaySets({ displaySetId: 'one', options });
  viewport.setDisplaySetAppearance('one', {
    voiRange: { lower: 0, upper: 255 },
  });
  await showWholeVolume(viewport);

  for (const k of [2, 9, 14]) {
    expect(
      Math.abs(greyAt(viewport, [-16, -16, k]) - phaseGrey(k, 1))
    ).toBeLessThan(3);
  }
});

const COLOURS = [
  [200, 40, 40],
  [40, 200, 40],
  [40, 40, 200],
  [200, 200, 40],
  [40, 200, 200],
  [200, 40, 200],
];
const COLOUR_SLICES = 6;
/** Which colour a pixel has: another one in each slice, and in each half. */
const colourNumber = (y: number, k: number) =>
  (k + (y < PART10_SIZE / 2 ? 0 : 2)) % COLOURS.length;
/** The equations of PS3.3 C.7.6.3.1.2. */
const toYbr = ([r, g, b]: number[]) =>
  [
    0.299 * r + 0.587 * g + 0.114 * b,
    -0.1687 * r - 0.3313 * g + 0.5 * b + 128,
    0.5 * r - 0.4187 * g - 0.0813 * b + 128,
  ].map(Math.round);

/** The samples of a slice, from those of its pixels, as the file stores them. */
function samplesOf(k: number, sample: (colour: number) => number[]) {
  return Array.from({ length: PART10_SIZE ** 2 }, (_, i) =>
    sample(colourNumber(Math.floor(i / PART10_SIZE), k))
  );
}

const bytes = (values: number[]) => Uint8Array.from(values).buffer;
const palette = (entries: number, first: number, bits: number) => {
  const channel = (c: number) => {
    const values = Array.from(
      { length: entries },
      (_, i) => COLOURS[i % COLOURS.length][c] * (bits === 16 ? 257 : 1)
    );
    return [
      bits === 16 ? Uint16Array.from(values).buffer : bytes(values),
    ] as unknown;
  };
  const descriptor = [entries, first, bits];

  return {
    PhotometricInterpretation: 'PALETTE COLOR',
    RedPaletteColorLookupTableDescriptor: descriptor,
    GreenPaletteColorLookupTableDescriptor: descriptor,
    BluePaletteColorLookupTableDescriptor: descriptor,
    RedPaletteColorLookupTableData: channel(0),
    GreenPaletteColorLookupTableData: channel(1),
    BluePaletteColorLookupTableData: channel(2),
    _vrMap: {
      RedPaletteColorLookupTableDescriptor: 'US',
      GreenPaletteColorLookupTableDescriptor: 'US',
      BluePaletteColorLookupTableDescriptor: 'US',
      RedPaletteColorLookupTableData: 'OW',
      GreenPaletteColorLookupTableData: 'OW',
      BluePaletteColorLookupTableData: 'OW',
    },
  };
};
const BYTE = { BitsAllocated: 8, BitsStored: 8, HighBit: 7 };
const THREE = { ...BYTE, SamplesPerPixel: 3, PlanarConfiguration: 0 };

/** The attributes of slice k in each way that a file can store colours. */
const COLOUR_FILES: Record<string, (k: number) => Record<string, unknown>> = {
  RGB: (k) => ({
    ...THREE,
    PhotometricInterpretation: 'RGB',
    PixelData: bytes(samplesOf(k, (n) => COLOURS[n]).flat()),
  }),
  YBR_FULL: (k) => ({
    ...THREE,
    PhotometricInterpretation: 'YBR_FULL',
    PixelData: bytes(samplesOf(k, (n) => toYbr(COLOURS[n])).flat()),
  }),
  'YBR_FULL, plane by plane': (k) => ({
    ...THREE,
    PlanarConfiguration: 1,
    PhotometricInterpretation: 'YBR_FULL',
    PixelData: bytes(
      [0, 1, 2].flatMap((c) =>
        samplesOf(k, (n) => [toYbr(COLOURS[n])[c]]).flat()
      )
    ),
  }),
  YBR_FULL_422: (k) => ({
    ...THREE,
    PhotometricInterpretation: 'YBR_FULL_422',
    // Two pixels of a row: Y1, Y2, CB, CR.
    PixelData: bytes(
      samplesOf(k, (n) => toYbr(COLOURS[n]))
        .filter((_, i) => i % 2 === 0)
        .flatMap(([y, cb, cr]) => [y, y, cb, cr])
    ),
  }),
  'a palette with indices in bytes': (k) => ({
    ...BYTE,
    ...palette(256, 0, 8),
    PixelData: bytes(samplesOf(k, (n) => [n]).flat()),
  }),
  'a palette with indices in 16 bits': (k) => ({
    ...palette(6, 1000, 16),
    PixelData: Uint16Array.from(samplesOf(k, (n) => [1000 + n]).flat()).buffer,
  }),
};

test.each(
  Object.keys(COLOUR_FILES).flatMap((name) =>
    RENDER_PATHS.map((path) => ({ name, ...path }))
  )
)(
  'panes show the colours of a DICOM volume: $name ($renderBackend, $textureMode)',
  async ({ name, ...path }) => {
    const viewport = await open();
    undo.push(initPart10());
    const imageIds = Array.from({ length: COLOUR_SLICES }, (_, k) =>
      addPart10File(
        {
          ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
          ImagePositionPatient: [0, 0, 4 * k],
          InstanceNumber: k + 1,
          WindowCenter: undefined,
          WindowWidth: undefined,
          ...COLOUR_FILES[name](k),
        },
        [0]
      )
    );
    const isNear = (shown: ArrayLike<number>, wanted: number[]) =>
      wanted.every((value, c) => Math.abs(shown[c] - value) < 6);
    displaySetRegistry.add('colours', { imageIds });
    // The headers come with the files. No image is in the cache yet, so the
    // volume counts its components by the header.
    await Promise.all(imageIds.map((id) => imageLoader.loadImage(id)));
    expect(cache.getImage(imageIds[0])).toBeUndefined();

    for (const orientation of [SAGITTAL, AXIAL]) {
      await viewport.setDisplaySets({
        displaySetId: 'colours',
        options: { ...path, orientation },
      });
      viewport.setDisplaySetAppearance('colours', {
        voiRange: { lower: 0, upper: 255 },
      });
      await showWholeVolume(viewport);

      const shownK = viewport.getViewReference().cameraFocalPoint[2] / 4;
      const slices =
        orientation === SAGITTAL ? [1, 2, 3, 4] : [Math.round(shownK)];

      for (const k of slices) {
        for (const y of [8, 24]) {
          const shown = colourAt(viewport, [16, y, 4 * k]);
          const wanted = COLOURS[colourNumber(y, k)];

          expect(
            isNear(shown, wanted),
            `${orientation} ${y} ${k}: ${shown} for ${wanted}`
          ).toBe(true);
        }
      }
    }

    // The voxels, as statistics and exports read them.
    const [volume] = cache.getVolumes();
    const all = volume.voxelManager.getCompleteScalarDataArray();
    expect(volume.voxelManager.numberOfComponents).toBe(3);
    expect(all).toHaveLength(PART10_SIZE ** 2 * COLOUR_SLICES * 3);
    for (let k = 0; k < COLOUR_SLICES; k++) {
      const voxel = (k * PART10_SIZE + 20) * PART10_SIZE + 5;
      expect(
        isNear(
          (all as Uint8Array).slice(voxel * 3, voxel * 3 + 3),
          COLOURS[colourNumber(20, k)]
        )
      ).toBe(true);
    }
  }
);

test.each([Core.RenderBackends.GPU, Core.RenderBackends.CPU])(
  'a stack shows the colours of images that an application made (%s)',
  async (renderBackend) => {
    const viewport = await open();
    const imageIds = COLOURS.map((colour, k) => {
      const imageId = `local-colour-${renderBackend}:${k}`;
      const image = imageLoader.createAndCacheLocalImage(imageId, {
        scalarData: Uint8Array.from(
          { length: 16 * 16 * 3 },
          (_, i) => colour[i % 3]
        ),
        dimensions: [16, 16],
        spacing: [1, 1],
        origin: [0, 0, k],
      });
      expect(image.numberOfComponents).toBe(3);
      return imageId;
    });
    displaySetRegistry.add('local', { imageIds });
    await viewport.setDisplaySets({
      displaySetId: 'local',
      options: { renderBackend },
    });
    viewport.setDisplaySetAppearance('local', {
      voiRange: { lower: 0, upper: 255 },
    });

    for (const k of [0, 3]) {
      await viewport.setImageIdIndex(k);
      await renderAndWait(ctx.element, viewport);
      expect(colourAt(viewport, [8, 8, k])).toEqual(COLOURS[k]);
    }
  }
);

const SIZE = 64;

/**
 * An RGB series of a ball in the middle of a plain background. A step of 2
 * gives images with every second pixel, as a progressive load does first.
 */
function addBall(name: string, radius: number, step = 1) {
  const size = SIZE / step;
  const imageIds = Array.from({ length: SIZE }, (_, k) => `${name}:${k}`);
  const provider = (type: string, imageId: string) => {
    const k = imageIds.indexOf(imageId);
    if (k < 0) return;
    return {
      imagePlaneModule: {
        frameOfReferenceUID: 'ball',
        rows: SIZE,
        columns: SIZE,
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imagePositionPatient: [0, 0, k],
        pixelSpacing: [1, 1],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        sliceThickness: 1,
      },
      imagePixelModule: {
        bitsAllocated: 8,
        bitsStored: 8,
        highBit: 7,
        samplesPerPixel: 3,
        pixelRepresentation: 0,
        photometricInterpretation: 'RGB',
      },
      generalSeriesModule: { modality: 'XC', seriesInstanceUID: name },
      voiLutModule: { windowCenter: [128], windowWidth: [256] },
    }[type];
  };
  metaData.addProvider(provider, 30000);
  undo.push(() => metaData.removeProvider(provider));
  imageLoader.registerImageLoader(name, (imageId) => {
    const k = imageIds.indexOf(imageId);
    const pixels = new Uint8Array(size * size * 3).fill(20);
    for (let j = 0; j < size; j++)
      for (let i = 0; i < size; i++)
        if (Math.hypot(i * step - 32, j * step - 32, k - 32) <= radius)
          pixels.set([220, 120, 60], (j * size + i) * 3);
    const image = {
      imageId,
      rows: size,
      columns: size,
      height: size,
      width: size,
      color: true,
      rgba: false,
      slope: 1,
      intercept: 0,
      windowCenter: 128,
      windowWidth: 256,
      invert: false,
      sizeInBytes: pixels.byteLength,
      dataType: 'Uint8Array',
      numberOfComponents: 3,
      columnPixelSpacing: 1,
      rowPixelSpacing: 1,
      minPixelValue: 20,
      maxPixelValue: 220,
      photometricInterpretation: 'RGB',
      getPixelData: () => pixels,
      getCanvas: () => document.createElement('canvas'),
      voxelManager: utilities.VoxelManager.createImageVoxelManager({
        width: size,
        height: size,
        scalarData: pixels,
        numberOfComponents: 3,
      }),
    };
    return { promise: Promise.resolve(image as unknown as Types.IImage) };
  });
  displaySetRegistry.add(name, { imageIds });
}

const PLANES = [
  { orientation: AXIAL, axes: [0, 1] },
  { orientation: CORONAL, axes: [0, 2] },
  { orientation: SAGITTAL, axes: [1, 2] },
];

async function openBall(
  tool: { toolName: string },
  name: string,
  radius: number,
  orientation: string
) {
  const viewport = await open(tool);
  addBall(name, radius);
  await viewport.setDisplaySets({
    displaySetId: name,
    options: { orientation: orientation as Core.OrientationAxis },
  });
  await showWholeVolume(viewport);
  return viewport;
}

test.each(PLANES)(
  'a livewire contour follows a ball in an RGB volume ($orientation)',
  async ({ orientation, axes }) => {
    const radius = 20;
    const viewport = await openBall(
      LivewireContourTool,
      'colorball',
      radius,
      orientation
    );
    const canvasAt = (u: number, v: number) => {
      const world: Types.Point3 = [32, 32, 32];
      world[axes[0]] = u;
      world[axes[1]] = v;
      return viewport.worldToCanvas(world) as [number, number];
    };
    // Four points on the edge, and back to the first one.
    const corners = [
      [32 - radius, 32],
      [32, 32 - radius],
      [32 + radius, 32],
      [32, 32 + radius],
      [32 - radius, 32],
    ];
    for (const [u, v] of corners) {
      mouseMove(ctx.element, canvasAt(u, v));
      mouseClick(ctx.element, canvasAt(u, v));
      // The next click must not make a double click.
      await new Promise((resolve) => setTimeout(resolve, 450));
    }

    const [contour] = annotation.state.getAnnotations({
      toolName: LivewireContourTool.toolName,
    });
    const { polyline } = (
      contour.data as { contour: { polyline: Types.Point3[] } }
    ).contour;
    const points = polyline.map((p) => [p[axes[0]] - 32, p[axes[1]] - 32]);
    const area = Math.abs(
      points.reduce((sum, [x, y], i) => {
        const [nextX, nextY] = points[(i + 1) % points.length];
        return sum + (x * nextY - nextX * y) / 2;
      }, 0)
    );

    // Straight lines between the four points give 800 mm².
    const disc = Math.PI * radius ** 2;
    expect(Math.abs(area / disc - 1), `${area} mm²`).toBeLessThan(0.08);
    points.forEach(([x, y]) =>
      expect(Math.abs(Math.hypot(x, y) - radius)).toBeLessThan(2.5)
    );
  }
);

test.each(PLANES)(
  'a window drag on an RGB volume follows its values ($orientation)',
  async ({ orientation }) => {
    // The first third of the middle slice is plain background.
    const viewport = await openBall(
      WindowLevelTool,
      'smallball',
      9,
      orientation
    );
    const width = () => {
      const { voiRange } = viewport.getEffectiveDisplaySetAppearance(
        'smallball'
      ) as { voiRange: Types.VOIRange };
      return voiRange.upper - voiRange.lower;
    };
    const before = width();

    mouseDrag(ctx.element, [60, 200], [100, 200], { steps: 8 });

    // 40 pixels, in steps of 200 / 1024 per pixel for values from 20 to 220.
    expect(width() - before).toBeCloseTo((40 * 200) / 1024, 1);
    expect(cache.getVolumes()[0].voxelManager.numberOfComponents).toBe(3);
  }
);

test.each(
  [Core.RenderBackends.GPU, Core.RenderBackends.CPU].flatMap((backend) =>
    PLANES.map(({ orientation }) => ({ backend, orientation }))
  )
)(
  'reduced images show their colours in an RGB volume ($backend, $orientation)',
  async ({ backend, orientation }) => {
    const viewport = await open();
    addBall('reducedball', 20, 2);
    await viewport.setDisplaySets({
      displaySetId: 'reducedball',
      options: { orientation, renderBackend: backend, textureMode: '3d' },
    });
    viewport.setDisplaySetAppearance('reducedball', {
      voiRange: { lower: 0, upper: 255 },
    });
    await showWholeVolume(viewport);

    const canvas = viewport.getCanvas();
    const pixel = canvas
      .getContext('2d')
      .getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data;
    [220, 120, 60].forEach((value, i) =>
      expect(Math.abs(pixel[i] - value), String(pixel)).toBeLessThan(6)
    );
  }
);
