import { afterEach, test, expect } from 'vitest';
import {
  volumeLoader,
  utilities,
  imageLoader,
  cache,
} from '@cornerstonejs/core';
import {
  BrushTool,
  CircleScissorsTool,
  RectangleScissorsTool,
  SphereScissorsTool,
  PaintFillTool,
  context,
  segmentation,
  Enums,
  utilities as toolUtilities,
} from '@cornerstonejs/tools';
import {
  setupTools,
  mouseDrag,
  mouseDragPath,
  renderAndWait,
  type ToolsContext,
} from './harness';
const history = utilities.HistoryMemo.DefaultHistoryMemo;
const id = 'other-series';
const api = toolUtilities.segmentation;
let ctx: ToolsContext;
afterEach(() => {
  ctx?.cleanup();
  ctx = undefined;
});
async function start(
  Tool:
    | typeof BrushTool
    | typeof PaintFillTool
    | typeof CircleScissorsTool
    | typeof RectangleScissorsTool
    | typeof SphereScissorsTool,
  strategy = 'FILL_INSIDE_CIRCLE',
  renderMode: 'vtkFrame' | 'canvasFrame' = 'vtkFrame',
  threshold: Record<string, unknown> = { isDynamic: true, dynamicRadius: 3 },
  preview = false
) {
  ctx = await setupTools({
    tools: [Tool],
    viewport: { renderMode, width: 256, height: 256 },
  });
  const instance = 'mask-tool';
  if (Tool === BrushTool) {
    ctx.toolGroup.addToolInstance(instance, BrushTool.toolName, {
      activeStrategy: strategy,
      preview: { enabled: preview },
      ...(strategy === 'THRESHOLD_INSIDE_CIRCLE' ? { threshold } : {}),
    });
  }
  ctx.toolGroup.setToolActive(Tool === BrushTool ? instance : Tool.toolName, {
    bindings: [{ mouseButton: Enums.MouseBindings.Primary }],
  });
  if (Tool === BrushTool) api.setBrushSizeForToolGroup(ctx.toolGroupId, 4);
  return ctx.viewport;
}

function mask() {
  const volume = volumeLoader.createLocalVolume(id, {
    scalarData: new Uint8Array(128 * 128 * 9),
    dimensions: [128, 128, 9],
    spacing: [0.5, 0.5, 1],
    origin: [0, 0, -4],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    metadata: {
      Modality: 'SEG',
      FrameOfReferenceUID: ctx.viewport.getFrameOfReferenceUID(),
      PhotometricInterpretation: 'MONOCHROME2',
      SamplesPerPixel: 1,
      BitsAllocated: 8,
      BitsStored: 8,
      HighBit: 7,
      ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
      PixelSpacing: [0.5, 0.5],
      Columns: 128,
      Rows: 128,
      VOILUTFunction: 'LINEAR',
      PixelRepresentation: 0,
      voiLut: [{ windowCenter: 128, windowWidth: 256 }],
    },
  });
  activate({ volumeId: id });
  return volume;
}
function activate(data: { volumeId?: string; imageIds?: string[] }) {
  segmentation.addSegmentations([
    {
      segmentationId: id,
      segments: { 1: {} },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data,
      },
    },
  ]);
  const view = context.forViewport(ctx.viewport);
  view.configure({ activeSegmentationId: id });
  expect(
    view.check('paint', { segmentationId: id, segmentIndex: 1 }).allowed
  ).toBe(true);
  history.clear();
}

for (const dynamic of [true, false]) {
  test(
    'samples a differently spaced intensity grid in world coordinates, dynamic ' +
      dynamic,
    async () => {
      const volumeId = 'intensity';
      const viewport = await start(
        BrushTool,
        'THRESHOLD_INSIDE_CIRCLE',
        'vtkFrame',
        {
          volumeId,
          isDynamic: dynamic,
          dynamicRadius: 0,
          ...(dynamic ? {} : { range: [200, 200] }),
        }
      );
      const volume = mask();
      const dimensions: [number, number, number] = [64, 64, 5];
      volumeLoader.createLocalVolume(volumeId, {
        scalarData: Uint8Array.from({ length: 64 * 64 * 5 }, (_, i) =>
          i % 64 === 32 ? 200 : 40
        ),
        dimensions,
        spacing: [1, 1, 1],
        origin: [0, 0, -2],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        metadata: { ...volume.metadata, Modality: 'CT' },
      });
      const [x, y] = viewport.worldToCanvas([32, 32, 0]);
      mouseDrag(ctx.element, [x, y], [x, y + 8], { steps: 3 });
      const pixels = Uint8Array.from(
        volume.voxelManager.getCompleteScalarDataArray()
      );
      expect(pixels.some(Boolean)).toBe(true);
      const columns = new Set<number>();
      pixels.forEach((value, index) => {
        if (value) columns.add(index % 128);
      });
      expect([...columns].sort()).toEqual([63, 64]);
    }
  );
}

test.each([
  [300, [0, 1, 1, 1, 1, 0]],
  [100, [0, 1, 0, 0, 0, 0]],
] as const)(
  'a threshold preview includes both limits of [100, %i] at the nearest sample',
  async (upper, expected) => {
    const volumeId = 'preview-source';
    const viewport = await start(
      BrushTool,
      'THRESHOLD_INSIDE_CIRCLE',
      'vtkFrame',
      { volumeId, range: [100, upper] },
      true
    );
    const volume = mask();
    const samples = [99, 100, 101, 299, 300, 301];
    volumeLoader.createLocalVolume(volumeId, {
      scalarData: Uint16Array.from(
        { length: 64 * 64 * 5 },
        (_, index) => samples[(index % 64) - 29] ?? 0
      ),
      dimensions: [64, 64, 5],
      spacing: [1, 1, 1],
      origin: [0, 0, -2],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      metadata: {
        ...volume.metadata,
        Modality: 'CT',
        BitsAllocated: 16,
        BitsStored: 16,
        HighBit: 15,
      },
    });
    const [x, y] = viewport.worldToCanvas([32, 32, 0]);
    const read = () =>
      samples.map((_, i) => volume.voxelManager.getAtIJK(2 * (29 + i), 64, 4));
    const draw = () =>
      mouseDrag(ctx.element, [x, y - 8], [x, y + 8], { steps: 4 });
    const empty = samples.map(() => 0);
    draw();
    expect(read()).toEqual(empty);
    expect(segmentation.getPreview(viewport).reject()).toBe(true);
    expect(read()).toEqual(empty);
    draw();
    expect(segmentation.getPreview(viewport).accept()).toBe(true);
    expect(read()).toEqual(expected);
    expect(history.undo()).toBe(true);
    expect(read()).toEqual(empty);
    expect(history.redo()).toBe(true);
    expect(read()).toEqual(expected);
  }
);

test('picks in the mask grid without an overlay actor, rejects points outside its bounds', async () => {
  const viewport = await start(BrushTool);
  const volume = mask();
  const pos = viewport.canvasToWorld([128, 128]);
  const ijk = utilities.transformWorldToIndex(volume.imageData, pos);
  volume.voxelManager.setAtIJK(ijk[0], ijk[1], ijk[2], 1);
  expect(api.getSegmentIndexAtWorldPoint(id, pos, { viewport })).toBe(1);
  expect(
    api.getSegmentIndexAtLabelmapBorder(id, pos, { viewport, searchRadius: 4 })
  ).toBe(1);
  expect(
    api.getSegmentIndexAtWorldPoint(id, [pos[0] + 64, pos[1] - 0.5, pos[2]], {
      viewport,
    })
  ).toBeUndefined();
});

for (const [Tool, strategy] of [
  [BrushTool, 'FILL_INSIDE_CIRCLE'],
  [BrushTool, 'FILL_INSIDE_SPHERE'],
  [PaintFillTool, 'fill'],
  [RectangleScissorsTool, 'rectangle'],
  [CircleScissorsTool, 'circle'],
  [SphereScissorsTool, 'sphere'],
] as const) {
  test(
    strategy +
      ' edits the same grid over acquired and resliced images with one undo',
    async () => {
      const viewport = await start(Tool, strategy);
      const volume = mask();
      const bytes = () =>
        new Uint8Array(volume.voxelManager.getCompleteScalarDataArray());
      const draw = () =>
        mouseDrag(ctx.element, [116, 116], [150, 146], { steps: 5 });
      const center = viewport.canvasToWorld([128, 128]);
      const before = bytes();
      draw();
      const first = bytes();
      expect(first.some(Boolean)).toBe(true);
      expect(history.undo()).toBe(true);
      expect(bytes().every((x, i) => x === before[i])).toBe(true);
      expect(history.redo()).toBe(true);
      expect(bytes().every((x, i) => x === first[i])).toBe(true);
      history.undo();
      await viewport.ensureVolume();
      await renderAndWait(ctx.element, viewport);
      expect(viewport.canvasToWorld([128, 128])).toEqual(center);
      draw();
      expect(bytes().every((x, i) => x === first[i])).toBe(true);
      expect(history.undo()).toBe(true);
      expect(bytes().some(Boolean)).toBe(false);
    }
  );
}

test('creates a derived mask without switching the viewport path', async () => {
  const v = await start(BrushTool);
  const mode = v.getRenderPlan()[0].reslice;
  const made = await api.createLabelmapVolumeForViewport({
    viewportId: v.id,
    renderingEngineId: v.renderingEngineId,
  });
  expect(cache.getVolume(made).dimensions).toEqual([64, 64, 5]);
  expect(v.getRenderPlan()[0].reslice).toBe(mode);
});

test('a dynamic threshold paints identical masks on Canvas and WebGL, including undo and redo', async () => {
  const run = async (mode: 'vtkFrame' | 'canvasFrame') => {
    await start(BrushTool, 'THRESHOLD_INSIDE_CIRCLE', mode);
    const frames = imageLoader.createAndCacheDerivedLabelmapImages(
      ctx.imageIds
    );
    activate({ imageIds: frames.map((f) => f.imageId) });
    await renderAndWait(ctx.element, ctx.viewport);
    const bytes = () => new Uint8Array(frames[0].getPixelData());
    mouseDragPath(ctx.element, [
      [50, 96],
      [60, 95],
      [70, 95],
      [71, 115],
      [96, 130],
      [120, 143],
    ]);
    const result = bytes();
    expect(result.some(Boolean)).toBe(true);
    expect(history.undo()).toBe(true);
    expect(bytes().some(Boolean)).toBe(false);
    expect(history.redo()).toBe(true);
    expect(bytes()).toEqual(result);
    ctx.cleanup();
    ctx = undefined;
    return result;
  };
  expect(await run('canvasFrame')).toEqual(await run('vtkFrame'));
});

for (const mode of ['vtkFrame', 'canvasFrame'] as const) {
  test(
    'projects independent mask geometry on the displayed frame with ' + mode,
    async () => {
      const viewport = await start(BrushTool, 'FILL_INSIDE_CIRCLE', mode);
      const volume = mask();
      segmentation.get(id).display.setStyle(
        {
          renderFill: true,
          fillAlpha: 1,
          renderOutline: false,
          color: [0, 255, 0],
        },
        'Labelmap'
      );
      const [x, y] = viewport.worldToCanvas([32, 32, 0]);
      const green = () => {
        const canvas = viewport.getCanvas();
        const [r, g, b] = canvas
          .getContext('2d')
          .getImageData(Math.round(x), Math.round(y), 1, 1).data;
        return g > Math.max(r, b) + 64;
      };
      mouseDrag(ctx.element, [x, y], [x + 5, y], { steps: 3 });
      expect(volume.voxelManager.getAtIJK(64, 64, 4)).toBe(1);
      await expect.poll(green).toBe(true);
      await viewport.setImageIdIndex(1);
      await renderAndWait(ctx.element, viewport);
      await expect.poll(green).toBe(false);
      await viewport.setImageIdIndex(0);
      await expect.poll(green).toBe(true);
      expect(history.undo()).toBe(true);
      await expect.poll(green).toBe(false);
    }
  );
}
