import { afterEach, expect, test } from 'vitest';
import {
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

function setBrush() {
  ctx.toolGroup.addToolInstance('paint', BrushTool.toolName, {
    activeStrategy: 'FILL_INSIDE_CIRCLE',
    preview: { enabled: false },
  });
  ctx.toolGroup.setToolActive('paint', {
    bindings: [{ mouseButton: Enums.MouseBindings.Secondary }],
  });
  toolUtilities.segmentation.setBrushSizeForToolGroup(ctx.toolGroupId, 2);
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

test('the acquired frame, its derived mask and its reconstruction agree on a tilted series', async () => {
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
        imagePositionPatient: [0, 0, 2.5 * k],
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
    const world: Types.Point3 = [32, 32 * column[1], 15 + 32 * column[2]];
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
    expect(vm.getAtIJK(32, 28, 0)).toBe(0);
    await renderAndWait(ctx.element, v);
    await expect.poll(() => color(world)[1]).toBeGreaterThan(200);
    expect(
      toolUtilities.segmentation.getSegmentIndexAtWorldPoint('mask', world, {
        viewport: v,
      })
    ).toBe(1);
    await v.ensureVolume();
    await center(world);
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
}, 16000);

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
    await segmentation.editSegmentMask(
      target,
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
    await segmentation.editSegmentMask(
      target,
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

test('paint checks reject a merged layer with multiple masks per source frame', async () => {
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
  const frames = () =>
    imageLoader
      .createAndCacheDerivedLabelmapImages(imageIds)
      .map((f) => f.imageId);
  await showMask({
    imageIds: [...frames(), ...frames()],
    referencedImageIds: imageIds,
  });
  const pane = context.forViewport(v);
  pane.configure({ activeSegmentationId: 'mask' });
  expect(
    pane.check('paint', { segmentationId: 'mask', segmentIndex: 1 })
  ).toMatchObject({ allowed: false, reason: 'representation' });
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
