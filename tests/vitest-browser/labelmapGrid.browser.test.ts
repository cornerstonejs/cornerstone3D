import { afterEach, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  eventTarget,
  Enums as Core,
  imageLoader,
  metaData,
  utilities,
  volumeLoader,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  BrushTool,
  context,
  segmentation,
  Enums,
  utilities as toolUtilities,
} from '@cornerstonejs/tools';
import { setupTools, type ToolsContext, renderAndWait } from './harness';
import { mouseClick, mouseDrag } from './harness/tools';

let ctx: ToolsContext;
afterEach(() => {
  ctx?.cleanup();
  ctx = undefined;
});

function makeVolume(id: string, spacing: number, z = 0, sagittal = false) {
  return volumeLoader.createLocalVolume(id, {
    scalarData: new Uint8Array(64 * 64 * 25),
    dimensions: [64, 64, 25],
    spacing: [1, 1, spacing],
    origin: sagittal ? [20, 0, 0] : [0, 0, z],
    direction: sagittal
      ? [0, 1, 0, 0, 0, 1, 1, 0, 0]
      : [1, 0, 0, 0, 1, 0, 0, 0, 1],
    metadata: {
      Modality: 'CT',
      FrameOfReferenceUID: 'same',
      PhotometricInterpretation: 'MONOCHROME2',
      SamplesPerPixel: 1,
      BitsAllocated: 8,
      BitsStored: 8,
      HighBit: 7,
      ImageOrientationPatient: sagittal
        ? [0, 1, 0, 0, 0, 1]
        : [1, 0, 0, 0, 1, 0],
      PixelSpacing: [1, 1],
      Columns: 64,
      Rows: 64,
      VOILUTFunction: 'LINEAR',
      PixelRepresentation: 0,
      voiLut: [{ windowCenter: 128, windowWidth: 256 }],
    },
  });
}

async function open(
  renderBackend: 'cpu' | 'gpu',
  id: string,
  initialImageIdIndex: number,
  textureMode: 'auto' | '3d' = 'auto'
) {
  const { viewport } = ctx;
  displaySetRegistry.add('ct', { volumeId: id });
  await viewport.setDisplaySets({
    displaySetId: 'ct',
    options: {
      renderBackend,
      textureMode,
      initialImageIdIndex,
      orientation: Core.OrientationAxis.AXIAL,
    },
  });
}

async function showMask(
  data:
    | { volumeId: string }
    | { imageIds: string[]; referencedImageIds: string[] }
) {
  segmentation.addSegmentations([
    {
      segmentationId: 'mask',
      segments: { 1: { color: [0, 255, 0] }, 2: { color: [255, 0, 255] } },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data,
      },
    },
  ]);
  segmentation.segmentIndex.setActiveSegmentIndex('mask', 1);
  segmentation
    .get('mask')
    .display.setStyle(
      { renderFill: true, fillAlpha: 1, renderOutline: false },
      'Labelmap'
    );
  await renderAndWait(ctx.element, ctx.viewport);
  await expect.poll(() => ctx.viewport.getRenderPlan().length).toBe(2);
}

function setBrush(
  activeStrategy = 'FILL_INSIDE_CIRCLE',
  radius = 2,
  threshold?: { range: number[] }
) {
  ctx.toolGroup.addToolInstance('paint', BrushTool.toolName, {
    activeStrategy,
    preview: { enabled: false },
    ...(threshold && { threshold: { ...threshold, isDynamic: false } }),
  });
  ctx.toolGroup.setToolActive('paint', {
    bindings: [{ mouseButton: Enums.MouseBindings.Secondary }],
  });
  toolUtilities.segmentation.setBrushSizeForToolGroup(ctx.toolGroupId, radius);
  utilities.HistoryMemo.DefaultHistoryMemo.clear();
}
async function center(point: Types.Point3) {
  ctx.viewport.setViewState({
    slice: { kind: 'volumePoint', sliceWorldPoint: point },
    anchorWorld: point,
    anchorCanvas: [0.5, 0.5],
  });
  await renderAndWait(ctx.element, ctx.viewport);
  return ctx.viewport.canvasToWorld([128, 128]);
}
function color(point: Types.Point3, view = ctx.viewport) {
  const canvas = view.getCanvas();
  const [x, y] = view.worldToCanvas(point);
  return Array.from(
    canvas
      .getContext('2d')
      .getImageData(
        Math.round((x * canvas.width) / view.element.clientWidth),
        Math.round((y * canvas.height) / view.element.clientHeight),
        1,
        1
      ).data
  );
}

const viewport = {
  skipDisplaySets: true,
  width: 256,
  height: 256,
  orientation: Core.OrientationAxis.AXIAL,
};
for (const backend of ['cpu', 'gpu'] as const) {
  test.each([
    [2, 0, 1],
    [4, 0.01, 0],
    [4, 0, 1],
    [4, -0.01, 1],
  ])(
    `${backend} displays, picks, paints and undoes on the same mask slice at spacing %d and origin %d`,
    async (spacing, origin, expected) => {
      ctx = await setupTools({ tools: [BrushTool], viewport });
      const source = makeVolume('local:ct', 2);
      const mask = makeVolume('local:mask', spacing, origin);
      await open(backend, source.volumeId, 1);
      const vm = mask.voxelManager;
      function fill(first: number, second: number) {
        for (let i = 26; i <= 38; i++)
          for (let j = 26; j <= 38; j++) {
            vm.setAtIJK(i, j, 0, first);
            vm.setAtIJK(i, j, 1, second);
          }
      }
      fill(1, 2);
      await showMask({ volumeId: mask.volumeId });
      setBrush();
      const world = await center(
        Array.from(source.imageData.indexToWorld([32, 32, 1])) as Types.Point3
      );
      expect(world[2]).toBeCloseTo(2, 6);
      expect(mask.imageData.worldToIndex(world)[2]).toBeCloseTo(
        (2 - origin) / spacing,
        5
      );
      await expect
        .poll(() => color(world)[expected === 0 ? 1 : 0])
        .toBeGreaterThan(200);
      expect(
        toolUtilities.segmentation.getSegmentIndexAtWorldPoint('mask', world, {
          viewport: ctx.viewport,
        })
      ).toBe(expected + 1);
      fill(0, 0);
      segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
        'mask'
      );
      await renderAndWait(ctx.element, ctx.viewport);
      mouseClick(ctx.element, [128, 128], {
        button: Enums.MouseBindings.Secondary,
      });
      const layers = () => [vm.getAtIJK(32, 32, 0), vm.getAtIJK(32, 32, 1)];
      await expect.poll(layers).toEqual(expected === 1 ? [0, 1] : [1, 0]);
      await expect.poll(() => color(world)[1]).toBeGreaterThan(200);
      utilities.HistoryMemo.DefaultHistoryMemo.undo();
      expect(layers()).toEqual([0, 0]);
      await expect.poll(() => color(world)[1]).toBeLessThan(32);
    },
    12000
  );
  test(`${backend} previews and erases only the higher mask slice at a midpoint`, async () => {
    ctx = await setupTools({ tools: [BrushTool], viewport });
    const ct = makeVolume('local:ct', 2);
    const mask = makeVolume('local:mask', 4);
    const vm = mask.voxelManager;
    vm.setAtIJK(32, 32, 0, 2);
    const values = () => [vm.getAtIJK(32, 32, 0), vm.getAtIJK(32, 32, 1)];
    await open(backend, ct.volumeId, 1);
    await showMask({ volumeId: mask.volumeId });
    setBrush();
    const { element, toolGroup } = ctx;
    toolGroup.setActiveStrategy('paint', 'ERASE_INSIDE_CIRCLE');
    toolGroup.addToolInstance('preview', BrushTool.toolName, {
      activeStrategy: 'FILL_INSIDE_CIRCLE',
      preview: { enabled: true },
    });
    toolGroup.setToolActive('preview', {
      bindings: [{ mouseButton: Enums.MouseBindings.Primary }],
    });
    toolUtilities.segmentation.setBrushSizeForToolGroup(ctx.toolGroupId, 2);
    const world = await center([32, 32, 2]);
    const pending = () => segmentation.getPreview(ctx.viewport);
    const history = utilities.HistoryMemo.DefaultHistoryMemo;
    mouseDrag(element, [100, 128], [156, 128], { steps: 10 });
    await expect.poll(pending).toBeDefined();
    expect(values()).toEqual([2, 0]);
    expect(pending().accept()).toBe(true);
    expect(values()).toEqual([2, 1]);
    await expect.poll(() => color(world)[1]).toBeGreaterThan(200);

    mouseClick(element, [128, 128], { button: Enums.MouseBindings.Secondary });
    await expect.poll(values).toEqual([2, 0]);
    expect(history.undo()).toBe(true);
    expect(values()).toEqual([2, 1]);
    expect(history.undo()).toBe(true);
    expect(values()).toEqual([2, 0]);
    expect(pending().reject()).toBe(true);
    expect(values()).toEqual([2, 0]);
  }, 12000);

  test.each([false, true])(
    `${backend} reports preparation in the mask grid (sagittal acquisition %s)`,
    async (sagittal) => {
      ctx = await setupTools({ tools: [], viewport });
      const v = ctx.viewport;
      const source = makeVolume('local:ct', 1);
      const mask = makeVolume('local:mask', 1, 0, sagittal);
      await open(backend, source.volumeId, 12);
      const changes: string[] = [];
      ctx.element.addEventListener(Core.Events.RENDER_PLAN_CHANGED, (event) => {
        const { current } = (event as CustomEvent).detail;
        if (current.role !== 'source') changes.push(current.reslice);
      });
      for (let x = 30; x <= 34; x++)
        for (let y = 16; y <= 48; y++)
          for (let z = 3; z <= 21; z++) {
            if ((y <= 24 && z <= 8) || (y >= 42 && z >= 15)) {
              const ijk = utilities.transformWorldToIndex(mask.imageData, [
                x,
                y,
                z,
              ]);
              mask.voxelManager.setAtIJK(ijk[0], ijk[1], ijk[2], 1);
            }
          }
      await showMask({ volumeId: mask.volumeId });
      const check = async (reslice: string) => {
        await expect
          .poll(() => v.getRenderPlan()[1])
          .toMatchObject({
            reslice,
            draw: backend === 'gpu' ? 'webgl' : 'canvas',
          });
        expect(changes.at(-1)).toBe(reslice);
      };
      await check(sagittal ? 'gather' : 'none');
      v.setOrientation(Core.OrientationAxis.SAGITTAL);
      await center([32, 32, 12]);
      const green = () =>
        [
          [20, 5],
          [20, 18],
          [45, 18],
          [45, 5],
        ].map(([y, z]) => color([32, y, z])[1] > 128);
      await expect.poll(green).toEqual([true, false, true, false]);
      expect(v.getRenderPlan()[0].reslice).toBe('gather');
      await check(sagittal ? 'none' : 'gather');
      v.setOrientation({
        viewPlaneNormal: [0.5, 0, Math.sqrt(3) / 2],
        viewUp: [0, -1, 0],
      });
      await center([32, 32, 12]);
      await check('resample');
    },
    16000
  );
}

test('a mask derived from 2 mm frames can be painted between centers without moving the viewport', async () => {
  ctx = await setupTools({
    tools: [BrushTool],
    viewport: { ...viewport, stack: { sliceCount: 9, barWidth: 0 } },
  });
  const { imageIds, viewport: v } = ctx;
  const planes = imageIds.map((id) => metaData.get('imagePlaneModule', id));
  const provider = (type: string, id: string) => {
    const i = imageIds.indexOf(id);
    if (type === 'imagePlaneModule' && i >= 0)
      return {
        ...planes[i],
        imagePositionPatient: [0, 0, 2 * i],
        sliceThickness: 2,
      };
  };
  metaData.addProvider(provider, 20000);
  try {
    displaySetRegistry.add('ct', { imageIds });
    await v.setDisplaySets({
      displaySetId: 'ct',
      options: {
        orientation: Core.OrientationAxis.AXIAL,
        initialImageIdIndex: 4,
      },
    });
    const frames = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
    await showMask({
      imageIds: frames.map((f) => f.imageId),
      referencedImageIds: imageIds,
    });
    setBrush();
    for (const z of [8.8, 9, 9.2]) {
      const world = await center([32, 32, z]);
      expect(world[2]).toBeCloseTo(z, 5);
      mouseClick(ctx.element, [128, 128], {
        button: Enums.MouseBindings.Secondary,
      });
      const hit = () => frames.map((f) => f.voxelManager.getAtIJK(32, 32, 0));
      await expect
        .poll(hit)
        .toEqual(frames.map((_, i) => Number(i === Math.round(z / 2))));
      expect(
        toolUtilities.segmentation.getSegmentIndexAtWorldPoint('mask', world, {
          viewport: v,
        })
      ).toBe(1);
      expect(v.canvasToWorld([128, 128])[2]).toBeCloseTo(z, 5);
      utilities.HistoryMemo.DefaultHistoryMemo.undo();
      expect(hit().some(Boolean)).toBe(false);
    }
  } finally {
    metaData.removeProvider(provider);
  }
}, 16000);

async function irregularSeries(
  shifted: boolean,
  run: (images: string[], positions: Types.Point3[]) => Promise<void>,
  phases = 1
) {
  const group = shifted ? [0, 2, 4, 6, 8] : [0, 2, 4, 6, 12];
  const depths = Array.from({ length: phases }, () => group).flat();
  ctx = await setupTools({
    tools: [BrushTool],
    viewport: {
      ...viewport,
      stack: { sliceCount: depths.length, barWidth: 0 },
    },
  });
  const { imageIds } = ctx;
  const positions = depths.map(
    (z, i) => [shifted && i === 2 ? 1 : 0, 0, z] as Types.Point3
  );
  const planes = imageIds.map((id) => metaData.get('imagePlaneModule', id));
  const provider = (type: string, id: string) => {
    const i = imageIds.indexOf(id);
    if (phases > 1 && i >= 0 && type === 'TemporalPositionIdentifier')
      return 1 + Math.floor(i / group.length);
    if (type === 'imagePlaneModule' && i >= 0)
      return {
        ...planes[i],
        imagePositionPatient: positions[i],
        sliceThickness: 2,
      };
  };
  metaData.addProvider(provider, 20000);
  try {
    await run(imageIds, positions);
  } finally {
    metaData.removeProvider(provider);
  }
}

test('an unavailable slab does not block reopening the acquisition', async () => {
  await irregularSeries(true, async (imageIds) => {
    const { viewport: v, element } = ctx;
    displaySetRegistry.add('ct', { imageIds });
    const mount = () =>
      v.setDisplaySets({
        displaySetId: 'ct',
        options: {
          orientation: Core.OrientationAxis.ACQUISITION,
          initialImageIdIndex: 2,
        },
      });
    await mount();
    v.setDisplaySetAppearance('ct', {
      slabThickness: 10,
      blendMode: Core.BlendModes.MAXIMUM_INTENSITY_BLEND,
    });
    await renderAndWait(element, v);
    await mount();
    await renderAndWait(element, v);
    expect(v.getCurrentImageId()).toBe(imageIds[2]);
    expect(await v.ensureVolume()).toBe(false);
    expect(v.canRenderOrientation(Core.OrientationAxis.SAGITTAL)).toBe(false);
  });
});

test.each([false, true])(
  'the sphere brush intersects the actual mask planes (shifted %s)',
  async (shifted) => {
    await irregularSeries(shifted, async (imageIds, positions) => {
      const { viewport: v, element } = ctx;
      displaySetRegistry.add('ct', { imageIds });
      await v.setDisplaySets({
        displaySetId: 'ct',
        options: {
          orientation: Core.OrientationAxis.ACQUISITION,
          initialImageIdIndex: 3,
        },
      });
      const frames = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
      await showMask({
        imageIds: frames.map((f) => f.imageId),
        referencedImageIds: imageIds,
      });
      setBrush('FILL_INSIDE_SPHERE', 3.25);
      v.setViewState({
        slice: { kind: 'stackIndex', imageIdIndex: 3 },
        anchorWorld: [32, 32, 6],
        anchorCanvas: [0.5, 0.5],
      });
      await renderAndWait(element, v);
      expect(v.getCurrentImageId()).toBe(imageIds[3]);
      const click = v.canvasToWorld([128, 128]);
      const painted = () =>
        frames.map((f) =>
          Array.from(f.getPixelData()).flatMap((v, i) => (v ? [i] : []))
        );
      const expected = frames.map((f, k) => {
        const [x, y, z] = positions[k];
        const indices: number[] = [];
        for (let j = 0; j < f.rows; j++)
          for (let i = 0; i < f.columns; i++) {
            if (
              Math.hypot(x + i - click[0], y + j - click[1], z - click[2]) <=
              3.25
            )
              indices.push(j * f.columns + i);
          }
        return indices;
      });
      expect(expected[2].length).toBeGreaterThan(0);
      mouseClick(element, [128, 128], {
        button: Enums.MouseBindings.Secondary,
      });
      await expect
        .poll(() => frames[3].voxelManager.getAtIJK(32, 32, 0))
        .toBe(1);
      expect(painted()).toEqual(expected);
      const history = utilities.HistoryMemo.DefaultHistoryMemo;
      expect(history.undo()).toBe(true);
      expect(painted()).toEqual(frames.map(() => []));
      expect(history.redo()).toBe(true);
      expect(painted()).toEqual(expected);
      expect(await v.ensureVolume()).toBe(false);
    });
  }
);

test('a threshold sphere can paint only the neighboring frame and undo it', async () => {
  await irregularSeries(false, async (imageIds) => {
    const { viewport: v, element } = ctx;
    const images = await Promise.all(
      imageIds.map((id) => imageLoader.loadAndCacheImage(id))
    );
    // Only a pixel in the neighboring plane passes the threshold.
    images[2].voxelManager.setAtIJK(32, 32, 0, 120);
    displaySetRegistry.add('ct', { imageIds });
    await v.setDisplaySets({
      displaySetId: 'ct',
      options: {
        orientation: Core.OrientationAxis.ACQUISITION,
        initialImageIdIndex: 3,
      },
    });
    const frames = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
    await showMask({
      imageIds: frames.map((f) => f.imageId),
      referencedImageIds: imageIds,
    });
    setBrush('THRESHOLD_INSIDE_SPHERE', 3.25, { range: [120, 120] });
    v.setViewState({
      slice: { kind: 'stackIndex', imageIdIndex: 3 },
      anchorWorld: [32, 32, 6],
      anchorCanvas: [0.5, 0.5],
    });
    await renderAndWait(element, v);
    mouseClick(element, [128, 128], { button: Enums.MouseBindings.Secondary });
    const painted = () => frames.map((f) => f.voxelManager.getAtIJK(32, 32, 0));
    await expect.poll(painted).toEqual([0, 0, 1, 0, 0]);
    expect(utilities.HistoryMemo.DefaultHistoryMemo.undo()).toBe(true);
    expect(painted()).toEqual([0, 0, 0, 0, 0]);
    expect(utilities.HistoryMemo.DefaultHistoryMemo.redo()).toBe(true);
    expect(painted()).toEqual([0, 0, 1, 0, 0]);
  });
});

test('a drag and its preview each own a whole sphere stroke across native planes', async () => {
  await irregularSeries(false, async (imageIds) => {
    const { viewport: v, element, toolGroup } = ctx;
    displaySetRegistry.add('ct', { imageIds });
    await v.setDisplaySets({
      displaySetId: 'ct',
      options: {
        orientation: Core.OrientationAxis.ACQUISITION,
        initialImageIdIndex: 3,
      },
    });
    const frames = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
    frames[2].voxelManager.setAtIJK(30, 32, 0, 2);
    await showMask({
      imageIds: frames.map((f) => f.imageId),
      referencedImageIds: imageIds,
    });
    setBrush('FILL_INSIDE_SPHERE', 3.25);
    segmentation.get('mask').segment(2).lock();
    toolGroup.addToolInstance('preview', BrushTool.toolName, {
      activeStrategy: 'FILL_INSIDE_SPHERE',
      preview: { enabled: true },
    });
    toolGroup.setToolActive('preview', {
      bindings: [{ mouseButton: Enums.MouseBindings.Primary }],
    });
    toolUtilities.segmentation.setBrushSizeForToolGroup(ctx.toolGroupId, 3.25);
    v.setViewState({
      slice: { kind: 'stackIndex', imageIdIndex: 3 },
      anchorWorld: [32, 32, 6],
      anchorCanvas: [0.5, 0.5],
    });
    await renderAndWait(element, v);
    const history = utilities.HistoryMemo.DefaultHistoryMemo;
    const painted = () => frames.map((f) => f.voxelManager.getAtIJK(32, 32, 0));
    const occupied = [0, 0, 1, 1, 0];
    const empty = frames.map(() => 0);
    const drag = (button) =>
      mouseDrag(element, [100, 128], [156, 128], { steps: 6, button });
    const pending = () => segmentation.getPreview(v);
    history.clear();
    drag(Enums.MouseBindings.Secondary);
    await expect.poll(painted).toEqual(occupied);
    expect(history.undo()).toBe(true);
    expect(painted()).toEqual(empty);
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toBe(true);
    expect(painted()).toEqual(occupied);
    expect(frames[2].voxelManager.getAtIJK(30, 32, 0)).toBe(2);
    toolGroup.setActiveStrategy('paint', 'ERASE_INSIDE_SPHERE');
    drag(Enums.MouseBindings.Secondary);
    await expect.poll(painted).toEqual(empty);
    expect(history.undo()).toBe(true);
    expect(painted()).toEqual(occupied);
    expect(history.redo()).toBe(true);
    expect(painted()).toEqual(empty);
    drag(Enums.MouseBindings.Primary);
    await expect.poll(pending).toBeDefined();
    expect(painted()).toEqual(empty);
    expect(history.undo()).toBe(true);
    expect(pending()).toBeUndefined();
    expect(history.redo()).toBe(true);
    expect(pending().reject()).toBe(true);
    expect(history.undo()).toBe(true);
    expect(pending().accept()).toBe(true);
    expect(painted()).toEqual(occupied);
    expect(history.undo()).toBe(true);
    expect(painted()).toEqual(empty);
    expect(pending()).toBeDefined();
    expect(history.redo()).toBe(true);
    expect(painted()).toEqual(occupied);
    expect(frames[2].voxelManager.getAtIJK(30, 32, 0)).toBe(2);
  });
});

test('a sphere preview on uneven frames stays on its dimension group', async () => {
  await irregularSeries(
    false,
    async (imageIds) => {
      const { viewport: v, element, toolGroup } = ctx;
      displaySetRegistry.add('ct', { imageIds });
      await v.setDisplaySets({
        displaySetId: 'ct',
        options: {
          orientation: Core.OrientationAxis.ACQUISITION,
          initialImageIdIndex: 3,
        },
      });
      const frames = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
      await showMask({
        imageIds: frames.map((f) => f.imageId),
        referencedImageIds: imageIds,
      });
      toolGroup.addToolInstance('preview', BrushTool.toolName, {
        activeStrategy: 'FILL_INSIDE_SPHERE',
        preview: { enabled: true },
      });
      toolGroup.setToolActive('preview', {
        bindings: [{ mouseButton: Enums.MouseBindings.Primary }],
      });
      toolUtilities.segmentation.setBrushSizeForToolGroup(
        ctx.toolGroupId,
        3.25
      );
      const jump = async (index: number) => {
        v.setViewState({
          slice: { kind: 'stackIndex', imageIdIndex: index },
          anchorWorld: [32, 32, 6],
          anchorCanvas: [0.5, 0.5],
        });
        await renderAndWait(element, v);
        expect(v.getCurrentImageId()).toBe(imageIds[index]);
      };
      const pending = () => segmentation.getPreview(v);
      await jump(3);
      mouseDrag(element, [100, 128], [156, 128], { steps: 6 });
      await expect.poll(pending).toBeDefined();
      await jump(8);
      expect(pending()).toBeUndefined();
      await jump(3);
      expect(pending().accept()).toBe(true);
      expect(frames.map((f) => f.voxelManager.getAtIJK(32, 32, 0))).toEqual([
        0, 0, 1, 1, 0, 0, 0, 0, 0, 0,
      ]);
    },
    2
  );
});

test('a partial match paints only the frame of the image that the reconstruction draws', async () => {
  await irregularSeries(true, async (imageIds) => {
    const { viewport: v, element } = ctx;
    await Promise.all(imageIds.map((id) => imageLoader.loadAndCacheImage(id)));
    const source = volumeLoader.createAndCacheVolumeFromImagesSync(
      'local:irregular',
      imageIds
    );
    displaySetRegistry.add('ct', { imageIds, volumeId: source.volumeId });
    await v.setDisplaySets({
      displaySetId: 'ct',
      options: { orientation: Core.OrientationAxis.AXIAL },
    });
    const frames = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
    // The layer names an image that is not there. The mask image itself still
    // knows the image that it is made on.
    const referencedImageIds = [...imageIds];
    referencedImageIds[0] = 'missing:0';
    for (const { voxelManager } of frames) voxelManager.setAtIJK(32, 32, 0, 1);
    const at = (column: number, image: number) =>
      source.imageData.indexToWorld([
        column,
        32,
        source.imageIds.indexOf(imageIds[image]),
      ]) as Types.Point3;
    const pick = (point: Types.Point3) =>
      toolUtilities.segmentation.getSegmentIndexAtWorldPoint('mask', point, {
        viewport: v,
      });
    const counts = () =>
      frames.map((f) => Array.from(f.getPixelData()).filter(Boolean).length);
    await center(at(32, 2));
    await showMask({
      imageIds: frames.map((f) => f.imageId),
      referencedImageIds,
    });
    setBrush();
    // Image 2 lies 1 mm beside the others. Its mask shows where the volume draws
    // that image.
    for (const image of [2, 0]) {
      await center(at(32, image));
      await expect.poll(() => color(at(32, image))[1]).toBeGreaterThan(200);
      expect(pick(at(32, image))).toBe(1);
      await center(at(24, image));
      mouseClick(element, [128, 128], {
        button: Enums.MouseBindings.Secondary,
      });
      await expect
        .poll(() => frames[image].voxelManager.getAtIJK(24, 32, 0))
        .toBe(1);
      expect(counts().flatMap((count, i) => (count > 1 ? [i] : []))).toEqual([
        image,
      ]);
      await expect.poll(() => color(at(24, image))[1]).toBeGreaterThan(200);
      expect(utilities.HistoryMemo.DefaultHistoryMemo.undo()).toBe(true);
      expect(counts()).toEqual([1, 1, 1, 1, 1]);
    }
  });
});

test.each([
  [false, 'auto'],
  [true, 'auto'],
  [false, '3d'],
  [true, '3d'],
] as const)(
  'an explicitly mounted reconstruction displays and picks the matching mask frames (shifted %s, texture %s)',
  async (shifted, textureMode) => {
    await irregularSeries(shifted, async (imageIds, positions) => {
      const { viewport: v, element } = ctx;
      await Promise.all(
        imageIds.map((id) => imageLoader.loadAndCacheImage(id))
      );
      const source = volumeLoader.createAndCacheVolumeFromImagesSync(
        'local:irregular',
        imageIds
      );
      displaySetRegistry.add('ct', { imageIds, volumeId: source.volumeId });
      const frames = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
      const k = source.imageIds.indexOf(imageIds[2]);
      const world = source.imageData.indexToWorld([32, 32, k]) as Types.Point3;
      frames[2].voxelManager.setAtIJK(32, 32, 0, 1);
      const mount = async (orientation: Core.OrientationAxis) => {
        await v.setDisplaySets({
          displaySetId: 'ct',
          options: { orientation, textureMode },
        });
        await center(world);
      };
      await mount(Core.OrientationAxis.AXIAL);
      await showMask({
        imageIds: frames.map((f) => f.imageId),
        referencedImageIds: imageIds,
      });
      setBrush();
      const pick = (point: Types.Point3) =>
        toolUtilities.segmentation.getSegmentIndexAtWorldPoint('mask', point, {
          viewport: v,
        });
      await expect.poll(() => color(world)[1]).toBeGreaterThan(200);
      expect(pick(world)).toBe(1);
      expect(
        toolUtilities.segmentation.getOrCreateSegmentationVolume('mask', 1)
      ).toBeUndefined();
      const mark = source.imageData.indexToWorld([24, 32, k]) as Types.Point3;
      await center(mark);
      mouseClick(element, [128, 128], {
        button: Enums.MouseBindings.Secondary,
      });
      await expect
        .poll(() => frames[2].voxelManager.getAtIJK(24, 32, 0))
        .toBe(1);
      await expect.poll(() => color(mark)[1]).toBeGreaterThan(200);
      await mount(Core.OrientationAxis.SAGITTAL);
      await center(mark);
      await expect.poll(() => color(mark)[1]).toBeGreaterThan(200);
      expect(pick(mark)).toBe(1);
      expect(utilities.HistoryMemo.DefaultHistoryMemo.undo()).toBe(true);
      await expect.poll(() => color(mark)[1]).toBeLessThan(30);
      expect(pick(mark)).toBeUndefined();
      // The acquired image uses its recorded position while the other pane
      // keeps the explicitly reconstructed grid. Both write the same frame.
      const other = document.createElement('div');
      other.style.cssText = 'width:256px;height:256px';
      document.body.appendChild(other);
      const { renderingEngine, toolGroup } = ctx;
      try {
        renderingEngine.enableElement({
          viewportId: 'native',
          type: Core.ViewportType.PLANAR,
          element: other,
        });
        const native = renderingEngine.getViewport<PlanarViewport>('native');
        toolGroup.addViewport(native.id, renderingEngine.id);
        await native.setDisplaySets({
          displaySetId: 'ct',
          options: {
            orientation: Core.OrientationAxis.ACQUISITION,
            initialImageIdIndex: 2,
          },
        });
        const [x, y, z] = positions[2];
        const cursor: Types.Point3 = [24 + x, 32 + y, z];
        native.setViewState({
          slice: { kind: 'stackIndex', imageIdIndex: 2 },
          anchorWorld: cursor,
          anchorCanvas: [0.5, 0.5],
        });
        await renderAndWait(other, native);
        // It names the reconstruction that the cache holds under the id of
        // its registration, as hasVolumeId does, and still draws the images,
        // so the brush writes the frame of the image on display.
        expect(native.getVolumeId()).toBe(source.volumeId);
        expect(native.getCurrentMode()).toBe('stack');
        expect(native.getCurrentImageId()).toBe(imageIds[2]);
        mouseClick(other, [128, 128], {
          button: Enums.MouseBindings.Secondary,
        });
        await expect
          .poll(() => frames[2].voxelManager.getAtIJK(24, 32, 0))
          .toBe(1);
        await expect.poll(() => color(cursor, native)[1]).toBeGreaterThan(200);
        await expect.poll(() => color(mark)[1]).toBeGreaterThan(200);
        expect(pick(mark)).toBe(1);
        expect(utilities.HistoryMemo.DefaultHistoryMemo.undo()).toBe(true);
        await expect.poll(() => color(mark)[1]).toBeLessThan(30);
      } finally {
        renderingEngine.disableElement('native');
        other.remove();
      }
    });
  }
);

test.each([0, 1])(
  'paint and pick on a tilted series with a %i mm displacement on one frame',
  async (shift) => {
    ctx = await setupTools({
      tools: [BrushTool],
      viewport: { ...viewport, stack: { sliceCount: 9, barWidth: 0 } },
    });
    const { imageIds, viewport: v } = ctx;
    const planes = imageIds.map((id) => metaData.get('imagePlaneModule', id));
    const angle = Math.PI / 12;
    const column = [0, Math.cos(angle), -Math.sin(angle)];
    const provider = (type: string, id: string) => {
      const k = imageIds.indexOf(id);
      if (type === 'imagePlaneModule' && k >= 0)
        return {
          ...planes[k],
          imageOrientationPatient: [1, 0, 0, ...column],
          rowCosines: [1, 0, 0],
          columnCosines: column,
          imagePositionPatient: [k === 6 ? shift : 0, 0, 2.5 * k],
          pixelSpacing: [1, 1],
          rowPixelSpacing: 1,
          columnPixelSpacing: 1,
          sliceThickness: 2.5 * column[1],
        };
    };
    metaData.addProvider(provider, 20000);
    try {
      displaySetRegistry.add('ct', { imageIds });
      await v.setDisplaySets({
        displaySetId: 'ct',
        options: {
          orientation: Core.OrientationAxis.ACQUISITION,
          initialImageIdIndex: 6,
        },
      });
      await renderAndWait(ctx.element, v);
      const frames = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
      await showMask({
        imageIds: frames.map((f) => f.imageId),
        referencedImageIds: imageIds,
      });
      setBrush();
      const world: Types.Point3 = [
        32 + shift,
        32 * column[1],
        15 + 32 * column[2],
      ];
      v.setViewState({
        slice: { kind: 'stackIndex', imageIdIndex: 6 },
        anchorWorld: world,
        anchorCanvas: [0.5, 0.5],
      });
      await renderAndWait(ctx.element, v);
      mouseClick(ctx.element, [128, 128], {
        button: Enums.MouseBindings.Secondary,
      });
      const vm = frames[6].voxelManager;
      await expect.poll(() => vm.getAtIJK(32, 32, 0)).toBe(1);
      const columns = Array.from(frames[6].getPixelData()).flatMap(
        (label, i) => (label ? [i % frames[6].columns] : [])
      );
      expect(
        Math.abs(columns.reduce((sum, x) => sum + x, 0) / columns.length - 32)
      ).toBeLessThan(0.5);
      expect(vm.getAtIJK(32, 28, 0)).toBe(0);
      await renderAndWait(ctx.element, v);
      await expect.poll(() => color(world)[1]).toBeGreaterThan(200);
      expect(
        toolUtilities.segmentation.getSegmentIndexAtWorldPoint('mask', world, {
          viewport: v,
        })
      ).toBe(1);
      if (shift) {
        // Asking for statistics must keep the frame route available. Making
        // an implicit volume here would also change the next reformat.
        await Promise.all(
          imageIds.map((id) => imageLoader.loadAndCacheImage(id))
        );
        const stats = await toolUtilities.segmentation.getStatistics({
          segmentationId: 'mask',
          segmentIndices: [1],
          viewport: v,
        });
        expect(stats).toMatchObject({ count: { value: columns.length } });
        expect(
          toolUtilities.segmentation.getReferenceVolumeForSegmentation('mask', {
            viewport: v,
          })
        ).toBeUndefined();
        expect(await v.ensureVolume()).toBe(false);
        expect(v.getCurrentImageId()).toBe(imageIds[6]);
      } else {
        await v.ensureVolume();
        await center(world);
      }
      await expect.poll(() => color(world)[1]).toBeGreaterThan(200);
      expect(
        toolUtilities.segmentation.getSegmentIndexAtWorldPoint('mask', world, {
          viewport: v,
        })
      ).toBe(1);
      expect(utilities.HistoryMemo.DefaultHistoryMemo.undo()).toBe(true);
      expect(vm.getAtIJK(32, 32, 0)).toBe(0);
    } finally {
      metaData.removeProvider(provider);
    }
  },
  16000
);

// The acquisition rows tilt, but the origins continue along patient Z.
// Check the actual painted footprint against an independent inverse of
// that grid. A constant-k polygon wrongly clips half the mask in WebGL.
test.each([
  ['gpu', '3d', 15],
  ['gpu', '3d', -15],
  ['gpu', 'auto', 15],
  ['cpu', 'auto', 15],
] as const)(
  'draws the whole axial brush footprint at %s %s and %i degrees',
  async (backend, texture, tilt) => {
    ctx = await setupTools({ tools: [BrushTool], viewport });
    const angle = (Math.PI * tilt) / 180;
    const cos = Math.cos(angle),
      sin = Math.sin(angle);
    const volumeId = 'local:tilt';
    const [nx, ny, nz] = [31, 30, 12];
    const spacing = 0.7;
    const dz = 2.5;
    const origin: Types.Point3 = [-10.5, -9.8, -12.2];
    const point: Types.Point3 = [
      0,
      origin[1] + 14 * spacing * cos,
      origin[2] + 6 * dz - 14 * spacing * sin,
    ];
    volumeLoader.createLocalVolume(volumeId, {
      scalarData: new Uint8Array(nx * ny * nz),
      dimensions: [nx, ny, nz],
      origin,
      spacing: [spacing, spacing, dz],
      direction: [1, 0, 0, 0, cos, -sin, 0, 0, 1],
      metadata: {
        Modality: 'CT',
        FrameOfReferenceUID: 'tilt',
        PhotometricInterpretation: 'MONOCHROME2',
        SamplesPerPixel: 1,
        BitsAllocated: 8,
        BitsStored: 8,
        HighBit: 7,
        ImageOrientationPatient: [1, 0, 0, 0, cos, -sin],
        PixelSpacing: [spacing, spacing],
        Columns: nx,
        Rows: ny,
        VOILUTFunction: 'LINEAR',
        PixelRepresentation: 0,
        voiLut: [{ windowCenter: 128, windowWidth: 256 }],
      },
    });
    await open(backend, volumeId, 6, texture);
    const mask = volumeLoader.createAndCacheDerivedLabelmapVolume(volumeId);
    await showMask({ volumeId: mask.volumeId });
    setBrush();
    const { viewport: v, element } = ctx;
    await center(point);
    if (texture === '3d')
      expect(v.getRenderPlan()[0].reslice).toBe('texture3d');
    mouseClick(element, [128, 128], { button: Enums.MouseBindings.Secondary });
    await expect.poll(() => mask.voxelManager.getAtIJK(15, 14, 6)).toBe(1);
    expect(
      toolUtilities.segmentation.getSegmentIndexAtWorldPoint('mask', point, {
        viewport: v,
      })
    ).toBe(1);
    await expect.poll(() => color(point)[1]).toBeGreaterThan(200);
    const canvas = v.getCanvas();
    const { width, height } = canvas;
    const expected = new Uint8Array(width * height);
    const columns = Array.from({ length: width }, (_, x) =>
      Math.round(
        (v.canvasToWorld([((x + 0.5) * element.clientWidth) / width, 128])[0] -
          origin[0]) /
          spacing
      )
    );
    for (let y = 0; y < height; y++) {
      const row = v.canvasToWorld([
        128,
        ((y + 0.5) * element.clientHeight) / height,
      ]);
      const j = (row[1] - origin[1]) / (spacing * cos);
      const k = (row[2] - origin[2] + j * spacing * sin) / dz;
      for (let x = 0; x < width; x++) {
        const i = columns[x];
        if (i >= 0 && i < nx && j >= -0.5 && j < ny - 0.5)
          expected[x + width * y] = Number(
            mask.voxelManager.getAtIJK(i, Math.round(j), Math.round(k))
          );
      }
    }
    expect(expected.reduce((sum, value) => sum + value, 0)).toBeGreaterThan(
      100
    );
    // Canvas first presents the interactive cut, then samples at screen
    // resolution. Require exact agreement on the finished frame.
    await expect
      .poll(() => {
        const pixels = canvas
          .getContext('2d')
          .getImageData(0, 0, width, height).data;
        let mismatches = 0;
        for (let n = 0; n < expected.length; n++)
          if (pixels[4 * n + 1] > 200 !== !!expected[n]) mismatches++;
        return mismatches;
      })
      .toBe(0);
    expect(utilities.HistoryMemo.DefaultHistoryMemo.undo()).toBe(true);
    await expect.poll(() => color(point)[1]).toBeLessThan(32);
  },
  15000
);

test('moving off the midpoint refreshes the mask even within one source slice', async () => {
  ctx = await setupTools({ tools: [], viewport });
  const ct = makeVolume('local:ct', 1);
  const mask = makeVolume('local:mask', 1);
  await open('gpu', ct.volumeId, 8);
  for (let y = 29; y < 36; y++)
    for (let x = 29; x < 36; x++) {
      mask.voxelManager.setAtIJK(x, y, 8, 1);
      mask.voxelManager.setAtIJK(x, y, 7, 2);
    }
  await showMask({ volumeId: mask.volumeId });
  for (const z of [8, 7.5, 7.3, 7, 7.5, 7.3]) {
    const world = await center([32, 32, z]);
    const higher = z >= 7.5;
    await expect.poll(() => color(world)[higher ? 1 : 0]).toBeGreaterThan(200);
    expect(
      toolUtilities.segmentation.getSegmentIndexAtWorldPoint('mask', world, {
        viewport: ctx.viewport,
      })
    ).toBe(higher ? 1 : 2);
  }
}, 12000);

test('replacing a mask volume under the same ID retires its preview only', async () => {
  ctx = await setupTools({ tools: [BrushTool], viewport });
  const ct = makeVolume('local:ct', 1);
  const mask = makeVolume('local:mask', 1);
  await open('gpu', ct.volumeId, 0);
  await showMask({ volumeId: mask.volumeId });
  await center([32, 32, 0]);
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  history.clear();
  const predict = () =>
    segmentation.modifySegment(
      segmentation.get('mask').segment(1),
      'set',
      ({ mask: pixels }) => {
        pixels[32 * 64 + 32] = 1;
        return pixels;
      },
      { viewport: ctx.viewport, preview: true }
    );
  await predict();
  const stale = segmentation.getPreview(ctx.viewport);
  expect(stale).toBeDefined();
  cache.removeVolumeLoadObject(mask.volumeId);
  for (const id of mask.imageIds) cache.removeImageLoadObject(id);
  const replacement = makeVolume(mask.volumeId, 1);
  const value = () => replacement.voxelManager.getAtIJK(32, 32, 0);
  expect(stale.accept()).toBe(false);
  expect(segmentation.getPreview(ctx.viewport)).toBeUndefined();
  expect(value()).toBe(0);
  expect(history.canUndo).toBe(false);
  await predict();
  expect(stale.reject()).toBe(false);
  expect(segmentation.getPreview(ctx.viewport).accept()).toBe(true);
  expect(value()).toBe(1);
  expect(history.undo()).toBe(true);
  expect(value()).toBe(0);
});

test.each(['accept', 'reject'] as const)(
  'an ordinary eraser trims a pending mask before %s',
  async (outcome) => {
    ctx = await setupTools({ tools: [BrushTool], viewport });
    const ct = makeVolume('local:ct', 1);
    const mask = makeVolume('local:mask', 1);
    const vm = mask.voxelManager;
    vm.setAtIJK(31, 32, 8, 1);
    await open('gpu', ct.volumeId, 8);
    await showMask({ volumeId: mask.volumeId });
    setBrush();
    ctx.toolGroup.setActiveStrategy('paint', 'ERASE_INSIDE_CIRCLE');
    const world = await center([32, 32, 8]);
    const target = { segmentationId: 'mask', segmentIndex: 1 };
    await segmentation.modifySegment(
      segmentation.get(target.segmentationId).segment(target.segmentIndex),
      'set',
      ({ mask: pixels }) => {
        for (let y = 25; y <= 39; y++)
          for (let x = 25; x <= 39; x++) pixels[8 * 64 * 64 + y * 64 + x] = 1;
        return pixels;
      },
      { viewport: ctx.viewport, preview: true }
    );
    const pending = () => segmentation.getPreview(ctx.viewport);
    await expect.poll(() => color(world)[1]).toBeGreaterThan(200);
    expect(vm.getAtIJK(32, 32, 8)).toBe(0);
    mouseClick(ctx.element, [128, 128], {
      button: Enums.MouseBindings.Secondary,
    });
    await expect.poll(() => color(world)[1]).toBeLessThan(32);
    expect(vm.getAtIJK(31, 32, 8)).toBe(0);
    expect(pending()[outcome]()).toBe(true);
    expect(vm.getAtIJK(32, 32, 8)).toBe(0);
    expect(vm.getAtIJK(31, 32, 8)).toBe(0);
    expect(vm.getAtIJK(37, 32, 8)).toBe(outcome === 'accept' ? 1 : 0);
  },
  12000
);

test('erasing only pending voxels repaints peers and can be undone before acceptance', async () => {
  ctx = await setupTools({ tools: [BrushTool], viewport });
  const ct = makeVolume('local:ct', 1);
  const mask = makeVolume('local:mask', 1);
  await open('gpu', ct.volumeId, 8);
  const element = document.createElement('div');
  element.style.cssText = 'width:256px;height:256px';
  document.body.appendChild(element);
  try {
    ctx.renderingEngine.enableElement({
      viewportId: 'peer',
      type: Core.ViewportType.PLANAR,
      element,
    });
    const peer = ctx.renderingEngine.getViewport<PlanarViewport>('peer');
    await peer.setDisplaySets({
      displaySetId: 'ct',
      options: {
        renderBackend: 'cpu',
        orientation: Core.OrientationAxis.AXIAL,
        initialImageIdIndex: 8,
      },
    });
    await showMask({ volumeId: mask.volumeId });
    setBrush();
    ctx.toolGroup.setActiveStrategy('paint', 'ERASE_INSIDE_CIRCLE');
    const world = await center([32, 32, 8]);
    peer.setViewState({
      slice: { kind: 'volumePoint', sliceWorldPoint: world },
    });
    await renderAndWait(element, peer);
    const target = { segmentationId: 'mask', segmentIndex: 1 };
    await segmentation.modifySegment(
      segmentation.get(target.segmentationId).segment(target.segmentIndex),
      'set',
      ({ mask: pixels }) => {
        for (let y = 25; y <= 39; y++)
          for (let x = 25; x <= 39; x++) pixels[8 * 64 * 64 + y * 64 + x] = 1;
        return pixels;
      },
      { viewport: ctx.viewport, preview: true }
    );
    const both = async (visible: boolean) => {
      await expect
        .poll(() => [ctx.viewport, peer].map((v) => color(world, v)[1] > 200))
        .toEqual([visible, visible]);
      expect(mask.voxelManager.getAtIJK(32, 32, 8)).toBe(0);
    };
    await both(true);
    mouseClick(ctx.element, [128, 128], {
      button: Enums.MouseBindings.Secondary,
    });
    await both(false);
    const history = utilities.HistoryMemo.DefaultHistoryMemo;
    expect(history.undo()).toBe(true);
    await both(true);
    expect(history.redo()).toBe(true);
    await both(false);
    const corrected = utilities.VoxelManager.forRender(mask.voxelManager)
      .getScalarData()
      .slice();
    expect(corrected.some(Boolean)).toBe(true);
    expect(segmentation.getPreview(peer).reject()).toBe(true);
    expect(segmentation.getPreview(ctx.viewport)).toBeUndefined();
    expect(history.undo()).toBe(true);
    expect(
      utilities.VoxelManager.forRender(mask.voxelManager).getScalarData()
    ).toEqual(corrected);
    await both(false);
    expect(history.redo()).toBe(true);
    expect(history.undo()).toBe(true);
    expect(history.undo()).toBe(true);
    await both(true);
    expect(history.redo()).toBe(true);
    await both(false);
    expect(segmentation.getPreview(ctx.viewport).accept()).toBe(true);
    expect(mask.voxelManager.getAtIJK(32, 32, 8)).toBe(0);
    expect(mask.voxelManager.getAtIJK(37, 32, 8)).toBe(1);
  } finally {
    element.remove();
  }
}, 15000);

test.each(['cpu', 'gpu'] as const)(
  'an oblique %s mask matches a pick at the same pixel centre',
  async (backend) => {
    ctx = await setupTools({
      tools: [BrushTool],
      viewport: { ...viewport, width: 257, height: 257 },
    });
    const ct = makeVolume('local:ct', 1),
      mask = makeVolume('local:mask', 1);
    for (let i = 25; i <= 39; i++)
      for (let j = 25; j <= 39; j++) {
        mask.voxelManager.setAtIJK(i, j, 7, 2);
        mask.voxelManager.setAtIJK(i, j, 8, 1);
      }
    await open(backend, ct.volumeId, 8);
    const v = ctx.viewport;
    await showMask({ volumeId: mask.volumeId });
    v.setOrientation({
      viewPlaneNormal: [0.5, 0, Math.sqrt(3) / 2],
      viewUp: [0, -1, 0],
    });
    for (const z of [7.3, 7.5, 7.7, 7.3]) {
      await center([32, 32, z]);
      const point = v.canvasToWorld([128.5, 128.5]);
      expect(point[2]).toBeCloseTo(z, 5);
      const picked = toolUtilities.segmentation.getSegmentIndexAtWorldPoint(
        'mask',
        point,
        { viewport: v }
      );
      expect(picked).toBe(z < 7.5 ? 2 : 1);
      const green = () =>
        v.getCanvas().getContext('2d').getImageData(128, 128, 1, 1).data[1];
      await expect.poll(green).toBe(picked === 1 ? 255 : 0);
    }
  },
  15000
);

test.each(['cpu', 'gpu'] as const)(
  'selects the upper label at an exact column tie on %s',
  async (renderBackend) => {
    ctx = await setupTools({
      tools: [],
      viewport: { ...viewport, width: 97, height: 83 },
    });
    const ids = Array.from({ length: 12 }, (_, k) => {
      const id = 'local:tie-' + k;
      imageLoader.createAndCacheLocalImage(id, {
        scalarData: new Uint8Array(24 * 20),
        dimensions: [24, 20],
        spacing: [0.7, 1.3],
        origin: [0, 0, k * 2.5],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        frameOfReferenceUID: 'same',
      });
      return id;
    });
    displaySetRegistry.add('ct', { imageIds: ids });
    const v = ctx.viewport;
    await v.setDisplaySets({
      displaySetId: 'ct',
      options: {
        renderBackend,
        orientation: Core.OrientationAxis.ACQUISITION,
        initialImageIdIndex: 5,
      },
    });
    const frames = imageLoader.createAndCacheDerivedLabelmapImages(ids);
    for (const frame of frames) {
      for (let j = 0; j < 20; j++) {
        frame.voxelManager.setAtIJK(11, j, 0, 1);
        frame.voxelManager.setAtIJK(12, j, 0, 2);
      }
    }
    await showMask({
      imageIds: frames.map((f) => f.imageId),
      referencedImageIds: ids,
    });
    const canvas = v.getCanvas();
    const x = Math.floor(canvas.width / 2);
    const y = Math.floor(canvas.height / 2);
    const boundary = v.canvasToWorld([
      canvas.clientWidth / 2,
      canvas.clientHeight / 2,
    ]);
    expect(boundary[0] / 0.7).toBeCloseTo(11.5, 5);
    // An odd device width puts the middle pixel exactly on the boundary.
    // The preceding pixel is in column 11 on either side of DPR rounding.
    const samples = () =>
      canvas.getContext('2d').getImageData(x - 1, y, 2, 1).data;
    await expect
      .poll(() => Array.from(samples()))
      .toEqual([0, 255, 0, 255, 255, 0, 255, 255]);
  }
);

test.each(['cpu', 'gpu'] as const)(
  'keeps a %s image and mask aligned with picks after fractional canvas rounding',
  async (backend) => {
    ctx = await setupTools({
      tools: [],
      viewport: { ...viewport, width: 95.375, height: 96.625 },
    });
    const ct = makeVolume('local:ct', 1);
    const mask = makeVolume('local:mask', 1);
    for (let j = 0; j < 64; j++) {
      for (let i = 0; i < 64; i += 2) {
        ct.voxelManager.setAtIJK(i, j, 12, 255);
        mask.voxelManager.setAtIJK(i, j, 12, 1);
      }
    }
    await open(backend, ct.volumeId, 12, backend === 'cpu' ? 'auto' : '3d');
    const v = ctx.viewport;
    v.setDisplaySetAppearance('ct', {
      voiRange: { lower: 0, upper: 255 },
      interpolationType: Core.InterpolationType.NEAREST,
    });
    // Compare every device pixel in a row with the voxel under its CSS
    // center. Skip the outer coverage pixels and exact nearest ties.
    async function check(maskVisible: boolean) {
      await renderAndWait(ctx.element, v);
      const canvas = v.getCanvas();
      const rect = canvas.getBoundingClientRect();
      const mid = Math.floor(canvas.height / 2);
      const row = canvas
        .getContext('2d')
        .getImageData(0, mid, canvas.width, 1).data;
      let compared = 0;
      const shifted: number[] = [];
      for (let x = 0; x < canvas.width; x++) {
        const [i] = v.canvasToWorld([
          ((x + 0.5) * rect.width) / canvas.width,
          ((mid + 0.5) * rect.height) / canvas.height,
        ]);
        if (i < 1 || i > 62 || Math.abs(i - Math.round(i)) > 0.49) continue;
        compared++;
        const white = row[4 * x] > 128;
        const green = row[4 * x + 1] - row[4 * x] > 64;
        if ((maskVisible ? green : white) !== (Math.round(i) % 2 === 0)) {
          shifted.push(x);
        }
      }
      expect(compared).toBeGreaterThan(40);
      expect(shifted).toEqual([]);
    }
    await check(false);
    await showMask({ volumeId: mask.volumeId });
    await check(true);
    ctx.element.style.width = '121.625px';
    ctx.element.style.height = '99.375px';
    ctx.renderingEngine.resize();
    await check(true);
    v.setViewState({ scale: [1.25, 1] });
    segmentation
      .get('mask')
      .display.setStyle({ renderOutline: true, outlineWidth: 1 }, 'Labelmap');
    await check(true);
  }
);

test.each([
  ['cpu', 'auto', 161],
  ['cpu', 'auto', 257],
  ['gpu', 'auto', 161],
  ['gpu', '3d', 161],
] as const)(
  'matches picks in both directions at a mask row boundary (%s %s %i)',
  async (backend, texture, size) => {
    ctx = await setupTools({
      tools: [],
      viewport: { ...viewport, width: size, height: size },
    });
    const ct = makeVolume('local:ct', 1);
    const mask = makeVolume('local:mask', 1);
    for (let i = 23; i <= 40; i++)
      for (let j = 23; j <= 40; j++) {
        mask.voxelManager.setAtIJK(i, j, 7, 2);
        mask.voxelManager.setAtIJK(i, j, 8, 1);
      }
    await open(backend, ct.volumeId, 8, texture);
    const v = ctx.viewport;
    await showMask({ volumeId: mask.volumeId });
    const canvas = v.getCanvas();
    const pixel = Math.floor(canvas.width / 2);
    const q = ((pixel + 0.5) * canvas.clientWidth) / canvas.width;
    for (const [renderOutline, smoothEdges] of [
      [false, false],
      [true, false],
      [true, true],
    ]) {
      segmentation
        .get('mask')
        .display.setStyle(
          { renderOutline, smoothEdges, outlineWidth: 1 },
          'Labelmap'
        );
      for (const viewPlaneNormal of [
        [1, 0, 0],
        [-1, 0, 0],
        [0, 1, 0],
        [0, -1, 0],
      ] as Types.Point3[]) {
        v.setOrientation({ viewPlaneNormal, viewUp: [0, 0, 1] });
        for (const z of [7.4999, 7.5, 7.5001]) {
          await center([32, 32, z]);
          const point = v.canvasToWorld([q, q]);
          const picked = toolUtilities.segmentation.getSegmentIndexAtWorldPoint(
            'mask',
            point,
            { viewport: v }
          );
          expect(picked).toBe(point[2] < 7.5 ? 2 : 1);
          const green = () =>
            canvas.getContext('2d').getImageData(pixel, pixel, 1, 1).data[1];
          await expect
            .poll(green, {
              message: JSON.stringify({
                renderOutline,
                smoothEdges,
                viewPlaneNormal,
                z,
                point,
                picked,
                pixel,
                width: canvas.width,
              }),
            })
            .toBe(picked === 1 ? 255 : 0);
        }
      }
    }
  },
  30000
);

test('an invalid labelmap transform cannot redirect an edit into a previous grid', async () => {
  ctx = await setupTools({ tools: [BrushTool], viewport });
  const ct = makeVolume('local:ct', 1);
  const mask = makeVolume('local:mask', 1);
  const pixels = mask.voxelManager;
  pixels.setAtIJK(32, 32, 8, 2);
  await open('cpu', ct.volumeId, 8);
  await showMask({ volumeId: mask.volumeId });
  setBrush();
  const world = await center([32, 32, 8]);
  const pick = () =>
    toolUtilities.segmentation.getSegmentIndexAtWorldPoint('mask', world, {
      viewport: ctx.viewport,
    });
  expect(pick()).toBe(2);
  const snapshot = () =>
    Uint8Array.from({ length: pixels.getScalarDataLength() }, (_, i) =>
      Number(pixels.getAtIndex(i))
    );
  const original = snapshot();
  mask.imageData.setSpacing([1, 1, 0]);
  try {
    expect(pick()).toBeUndefined();
    mouseClick(ctx.element, [128, 128], {
      button: Enums.MouseBindings.Secondary,
    });
    expect(snapshot()).toEqual(original);
    expect(utilities.HistoryMemo.DefaultHistoryMemo.canUndo).toBe(false);
  } finally {
    mask.imageData.setSpacing([1, 1, 1]);
  }
  expect(pick()).toBe(2);
});

test('a brush paints a merged layer with multiple masks per source frame', async () => {
  ctx = await setupTools({
    tools: [BrushTool],
    viewport: { ...viewport, stack: { sliceCount: 9, barWidth: 0 } },
  });
  const { imageIds, viewport: v } = ctx;
  displaySetRegistry.add('ct', { imageIds });
  await v.setDisplaySets({
    displaySetId: 'ct',
    options: { orientation: Core.OrientationAxis.AXIAL },
  });
  const frames = [
    ...imageLoader.createAndCacheDerivedLabelmapImages(imageIds),
    ...imageLoader.createAndCacheDerivedLabelmapImages(imageIds),
  ];
  await showMask({
    imageIds: frames.map((f) => f.imageId),
    referencedImageIds: imageIds,
  });
  const pane = context.forViewport(v);
  pane.configure({ activeSegmentationId: 'mask' });
  expect(
    pane.check('paint', { segmentationId: 'mask', segmentIndex: 1 })
  ).toEqual({ allowed: true });
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  setBrush();
  await center([32, 32, 4]);
  mouseClick(ctx.element, [128, 128], {
    button: Enums.MouseBindings.Secondary,
  });
  // A click waits for a second one before it paints.
  await expect.poll(() => history.canUndo, { timeout: 3000 }).toBe(true);
  // The segment has its own layer now, with one image for each slice.
  const { labelmaps, segmentBindings } =
    segmentation.state.getSegmentation('mask').representationData.Labelmap;
  const own = labelmaps[segmentBindings[1].labelmapId].imageIds;
  const painted = () =>
    own.filter((id) => cache.getImage(id).getPixelData().some(Boolean)).length;
  expect(own).toHaveLength(imageIds.length);
  expect(painted()).toBe(1);
  expect(frames.some((f) => f.getPixelData().some(Boolean))).toBe(false);
  expect(history.undo()).toBe(true);
  expect(painted()).toBe(0);
  expect(history.canUndo).toBe(false);
  expect(history.redo()).toBe(true);
  expect(painted()).toBe(1);
});

test('brush events index the spatial mask grid and leave out earlier strokes', async () => {
  ctx = await setupTools({
    tools: [BrushTool],
    viewport: { ...viewport, stack: { sliceCount: 13, barWidth: 0 } },
  });
  const { imageIds, viewport: v } = ctx;
  displaySetRegistry.add('ct', { imageIds });
  await v.setDisplaySets({
    displaySetId: 'ct',
    options: { orientation: Core.OrientationAxis.AXIAL },
  });
  const frames = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  await showMask({
    imageIds: frames.map((f) => f.imageId).reverse(),
    referencedImageIds: [...imageIds].reverse(),
  });
  setBrush();
  const changed: number[][] = [];
  const record = (event: CustomEvent) => {
    const { segmentationId, modifiedSlicesToUse } = event.detail;
    if (segmentationId === 'mask' && modifiedSlicesToUse?.length)
      changed.push([...modifiedSlicesToUse].sort((a, b) => a - b));
  };
  const key = Enums.Events.SEGMENTATION_DATA_MODIFIED;
  eventTarget.addEventListener(key, record);
  try {
    const spatialGrid =
      toolUtilities.segmentation.getOrCreateSegmentationVolume('mask', 1);
    const framesById = new Map(frames.map((frame) => [frame.imageId, frame]));
    const paintedSlices = () =>
      spatialGrid.imageIds.flatMap((id, k) =>
        framesById.get(id).voxelManager.getAtIJK(32, 32, 0) ? [k] : []
      );
    for (const z of [2, 9, 5]) {
      const before = new Set(paintedSlices());
      if (z === 5)
        ctx.toolGroup.setActiveStrategy('paint', 'FILL_INSIDE_SPHERE');
      const p = await center([32, 32, z]);
      changed.length = 0;
      mouseClick(ctx.element, [128, 128], {
        button: Enums.MouseBindings.Secondary,
      });
      await expect
        .poll(() => frames[z].voxelManager.getAtIJK(32, 32, 0))
        .toBe(1);
      await expect.poll(() => color(p)[1]).toBeGreaterThan(200);
      const expected = paintedSlices().filter((k) => !before.has(k));
      expect(expected.length).toBeGreaterThan(z === 5 ? 1 : 0);
      expect(changed.at(-1)).toEqual(expected);
    }
  } finally {
    eventTarget.removeEventListener(key, record);
  }
}, 16000);

test('zooming out refreshes an oblique mask even with an aligned mask first', async () => {
  ctx = await setupTools({ tools: [BrushTool], viewport });
  const ct = makeVolume('local:ct', 1);
  const aligned = makeVolume('local:aligned', 1);
  const c = Math.sqrt(3) / 2;
  // Rotate the other grid around the centre and label an area outside
  // the initial field of view. An old screen-sized cut has no such pixels.
  const direction: Types.Mat3 = [c, 0, -0.5, 0, 1, 0, 0.5, 0, c];
  const rotated = volumeLoader.createLocalVolume('local:rotated', {
    dimensions: [64, 64, 25],
    spacing: [1, 1, 1],
    direction,
    origin: [32 - c * 32 - 4, 0, 8 + 16 - c * 8],
    metadata: {
      ...ct.metadata,
      ImageOrientationPatient: direction.slice(0, 6),
    },
    scalarData: new Uint8Array(64 * 64 * 25),
  });
  for (let y = 26; y <= 52; y++)
    for (let x = 28; x <= 36; x++) rotated.voxelManager.setAtIJK(x, y, 8, 1);
  await open('gpu', ct.volumeId, 8);
  const v = ctx.viewport;
  await center([32, 32, 8]);
  v.setZoom(4);
  await showMask({ volumeId: aligned.volumeId });
  segmentation.addSegmentations([
    {
      segmentationId: 'rotated',
      segments: { 1: { color: [0, 255, 0] } },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: { volumeId: rotated.volumeId },
      },
    },
  ]);
  segmentation.get('rotated').display.setStyle(
    {
      renderFill: true,
      fillAlpha: 1,
      fillAlphaInactive: 1,
      renderOutline: false,
    },
    'Labelmap'
  );
  await renderAndWait(ctx.element, v);
  await expect.poll(() => color([32, 32, 8])[1]).toBeGreaterThan(160);
  // Establish a previous camera event after both layers have mounted.
  v.setZoom(3);
  await renderAndWait(ctx.element, v);
  await expect.poll(() => color([32, 32, 8])[1]).toBeGreaterThan(160);
  const outside: Types.Point3 = [32, 48, 8];
  expect(v.worldToCanvas(outside)[1]).toBeGreaterThan(256);
  v.setZoom(1);
  await renderAndWait(ctx.element, v);
  expect(v.worldToCanvas(outside)[1]).toBeLessThan(256);
  expect(
    toolUtilities.segmentation.getSegmentIndexAtWorldPoint('rotated', outside, {
      viewport: v,
    })
  ).toBe(1);
  await expect.poll(() => color(outside)[1]).toBeGreaterThan(160);
}, 10000);
