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

function greyAt(viewport: PlanarViewport, world: Types.Point3) {
  const canvas = viewport.getCanvas();
  const [x, y] = viewport
    .worldToCanvas(world)
    .map((value) => Math.round((value * canvas.width) / PANE));
  return canvas.getContext('2d').getImageData(x, y, 1, 1).data[0];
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
    imageLoader.registerImageLoader('nifti', cornerstoneNiftiImageLoader);
    const url = URL.createObjectURL(
      new Blob([
        niftiFile({
          ...file,
          dims: [32, 32, DEPTH],
          raw: (i: number) => raw(Math.floor(i / 1024)),
        }),
      ])
    );
    undo.push(() => URL.revokeObjectURL(url));
    const imageIds = await createNiftiImageIdsAndCacheMetadata({ url });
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
