import { afterEach, expect, test } from 'vitest';
import {
  cache,
  Enums as Core,
  eventTarget,
  imageLoader,
  utilities,
} from '@cornerstonejs/core';
import {
  BrushTool,
  context,
  Enums,
  segmentation,
  utilities as toolUtilities,
} from '@cornerstonejs/tools';
import {
  dispatchMouseDownOnElement,
  dispatchMouseMoveOnDocument,
  dispatchMouseUpOnDocument,
  mouseDrag,
  renderAndWait,
  setupTools,
  type HarnessRenderMode,
  type ToolsContext,
} from './harness';
import { wait } from './harness/wait';

// Set VITE_PREVIEW_BENCH=1 for the time of a drag on 512 x 512 x 60. It reports
// timings and has no limits that depend on the machine.
const large = import.meta.env.VITE_PREVIEW_BENCH === '1';
const history = utilities.HistoryMemo.DefaultHistoryMemo;
const next = () => new Promise(requestAnimationFrame);
type Point = [number, number];
let ctx: ToolsContext;
afterEach(() => {
  history.clear();
  ctx?.cleanup();
});

async function open(
  renderMode: HarnessRenderMode,
  {
    radius = 5,
    side = 64,
    sliceCount = 5,
    strategies = { paint: 'FILL_INSIDE_CIRCLE' } as Record<string, string>,
    preview = false,
  } = {}
) {
  ctx = await setupTools({
    tools: [BrushTool],
    viewport: {
      renderMode,
      width: 512,
      height: 512,
      stack: { rows: side, columns: side, sliceCount, barWidth: 0 },
    },
  });
  const { element, viewport, imageIds, toolGroup } = ctx;
  const images = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  segmentation.addSegmentations([
    {
      segmentationId: 'mask',
      segments: { 1: {}, 2: {} },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: images.map((image) => image.imageId),
          referencedImageIds: imageIds,
        },
      },
    },
  ]);
  context.forViewport(viewport).configure({ activeSegmentationId: 'mask' });
  segmentation.segmentIndex.setActiveSegmentIndex('mask', 1);
  segmentation
    .get('mask')
    .display.setStyle(
      { renderFill: true, fillAlpha: 1, renderOutline: false },
      'Labelmap'
    );
  for (const [name, activeStrategy] of Object.entries(strategies))
    toolGroup.addToolInstance(name, BrushTool.toolName, {
      activeStrategy,
      preview: { enabled: preview },
    });
  const use = (name: string) => {
    for (const other of Object.keys(strategies))
      toolGroup.setToolPassive(other);
    toolGroup.setToolActive(name, { bindings: [{ mouseButton: 1 }] });
    toolUtilities.segmentation.setBrushSizeForToolGroup(
      ctx.toolGroupId,
      radius
    );
  };
  use(Object.keys(strategies)[0]);
  await renderAndWait(element, viewport);
  await expect.poll(() => viewport.getRenderPlan().length).toBe(2);
  history.clear();
  const pixels = () =>
    images.flatMap(({ voxelManager }) => [
      ...(voxelManager.getScalarData() as Uint8Array),
    ]);
  return { images, use, pixels };
}

/** The colour on screen at a point of the canvas. */
function colorAt([x, y]: Point) {
  const canvas = ctx.viewport.getCanvas();
  const scale = canvas.width / ctx.element.clientWidth;
  return Array.from(
    canvas.getContext('2d').getImageData(x * scale, y * scale, 1, 1).data
  ).slice(0, 3);
}
const isRed = ([r, g, b]: number[]) => r > 150 && g < 100 && b < 100;
const isGray = ([r, g, b]: number[]) =>
  Math.abs(r - g) < 12 && Math.abs(g - b) < 12;

const modes: HarnessRenderMode[] = ['vtkFrame', 'canvasCpuSlice'];

test.each(modes)(
  '%s shows a stroke while it is drawn and stores it on release',
  async (renderMode) => {
    const { use, pixels } = await open(renderMode, {
      strategies: { paint: 'FILL_INSIDE_CIRCLE', erase: 'ERASE_INSIDE_CIRCLE' },
    });
    const { element } = ctx;
    const events: number[] = [];
    const heard = () => events.push(pixels().filter(Boolean).length);
    eventTarget.addEventListener(
      Enums.Events.SEGMENTATION_DATA_MODIFIED,
      heard
    );
    try {
      const middle: Point = [256, 256];
      dispatchMouseDownOnElement(element, [200, 256], 1);
      dispatchMouseMoveOnDocument(element, [230, 256], 1);
      dispatchMouseMoveOnDocument(element, [300, 256], 1);
      await expect.poll(() => isRed(colorAt(middle))).toBe(true);
      expect(isGray(colorAt([256, 100]))).toBe(true);
      expect(pixels().some(Boolean)).toBe(false);
      expect(segmentation.getPreview(ctx.viewport)).toBeUndefined();
      expect(events).toEqual([]);
      dispatchMouseUpOnDocument(element, [300, 256]);
      const count = pixels().filter((value) => value === 1).length;
      expect(count).toBeGreaterThan(100);
      expect(events).toEqual([count]);
      await next();
      await expect.poll(() => isRed(colorAt(middle))).toBe(true);

      use('erase');
      dispatchMouseDownOnElement(element, [240, 256], 1);
      dispatchMouseMoveOnDocument(element, [270, 256], 1);
      await expect.poll(() => isGray(colorAt(middle))).toBe(true);
      expect(pixels().filter(Boolean).length).toBe(count);
      dispatchMouseUpOnDocument(element, [270, 256]);
      expect(pixels().filter(Boolean).length).toBeLessThan(count);
      expect(events.length).toBe(2);
      expect(history.undo()).toBe(true);
      await expect.poll(() => isRed(colorAt(middle))).toBe(true);
      expect(history.undo()).toBe(true);
      await expect.poll(() => isGray(colorAt(middle))).toBe(true);
      expect(pixels().some(Boolean)).toBe(false);
      expect(history.canUndo).toBe(false);
    } finally {
      eventTarget.removeEventListener(
        Enums.Events.SEGMENTATION_DATA_MODIFIED,
        heard
      );
    }
  },
  20000
);

test.each(modes)(
  '%s draws the first stroke of a new number in the color that it gets',
  async (renderMode) => {
    const { pixels } = await open(renderMode);
    const { element } = ctx;
    segmentation.segmentIndex.setActiveSegmentIndex('mask', 5);
    const middle: Point = [256, 256];
    dispatchMouseDownOnElement(element, [200, 256], 1);
    dispatchMouseMoveOnDocument(element, [300, 256], 1);
    await expect.poll(() => isGray(colorAt(middle))).toBe(false);
    await next();
    await next();
    const during = colorAt(middle);
    expect(segmentation.get('mask').segment(5)).toBeUndefined();
    dispatchMouseUpOnDocument(element, [300, 256]);
    expect(segmentation.get('mask').segment(5)).toBeDefined();
    expect(pixels().filter((value) => value === 5).length).toBeGreaterThan(100);
    await renderAndWait(element, ctx.viewport);
    await next();
    await next();
    colorAt(middle).forEach((channel, i) =>
      expect(Math.abs(channel - during[i])).toBeLessThan(6)
    );
    expect(history.undo()).toBe(true);
    expect(segmentation.get('mask').segment(5)).toBeUndefined();
    await expect.poll(() => isGray(colorAt(middle))).toBe(true);
  },
  20000
);

test.each(modes)(
  '%s takes pending voxels from a segment on another layer',
  async (renderMode) => {
    await open(renderMode, {
      strategies: { paint: 'FILL_INSIDE_CIRCLE' },
    });
    const { element, viewport, toolGroup } = ctx;
    toolGroup.addToolInstance('preview', BrushTool.toolName, {
      activeStrategy: 'FILL_INSIDE_CIRCLE',
      preview: { enabled: true },
    });
    segmentation.segmentIndex.setActiveSegmentIndex('mask', 2);
    mouseDrag(element, [60, 60], [80, 60]);
    segmentation.helpers.moveSegmentToPrivateLabelmap('mask', 2);
    toolGroup.setToolPassive('paint');
    toolGroup.setToolActive('preview', { bindings: [{ mouseButton: 1 }] });
    toolUtilities.segmentation.setBrushSizeForToolGroup(ctx.toolGroupId, 5);
    mouseDrag(element, [180, 256], [330, 256], { steps: 6 });
    await expect.poll(() => segmentation.getPreview(viewport)).toBeDefined();
    toolGroup.setToolPassive('preview');
    toolGroup.setToolActive('paint', { bindings: [{ mouseButton: 1 }] });
    segmentation.segmentIndex.setActiveSegmentIndex('mask', 1);
    mouseDrag(element, [250, 200], [250, 320], { steps: 6 });
    const middle: Point = [250, 256];
    await expect.poll(() => isRed(colorAt(middle))).toBe(true);
    expect(segmentation.getPreview(viewport).accept()).toBe(true);
    await renderAndWait(element, viewport);
    await expect.poll(() => isRed(colorAt(middle))).toBe(true);
    const at = (point: Point) =>
      toolUtilities.segmentation.getSegmentIndexAtWorldPoint(
        'mask',
        viewport.canvasToWorld(point),
        { viewport }
      );
    expect(at(middle)).toBe(1);
    expect(at([190, 256])).toBe(2);
    expect(history.undo(2)).toBe(true);
    await expect.poll(() => isRed(colorAt(middle))).toBe(false);
    expect(segmentation.getPreview(viewport)).toBeDefined();
  },
  20000
);

test.each(
  modes.flatMap((renderMode) =>
    [false, true].map((preview) => [renderMode, preview] as const)
  )
)(
  '%s shows the segment under a stroke that keeps it while it is drawn, preview %s',
  async (renderMode, preview) => {
    const { pixels } = await open(renderMode, { preview });
    const { element, viewport, toolGroup } = ctx;

    // Both segments have to show at half their strength, and in the color that
    // they have after Accept.
    segmentation.get('mask').display.setStyle({ fillAlpha: 0.5 }, 'Labelmap');
    const color = segmentation
      .get('mask')
      .segment(1)
      .display.forViewport(viewport)
      .getColor();
    toolGroup.addToolInstance('stroke', BrushTool.toolName, {
      activeStrategy: 'FILL_INSIDE_CIRCLE',
      preview: { enabled: preview, previewColors: { 1: color } },
    });
    segmentation.segmentIndex.setActiveSegmentIndex('mask', 2);
    toolUtilities.segmentation.setBrushSizeForToolGroup(ctx.toolGroupId, 5);
    mouseDrag(element, [160, 256], [350, 256], { steps: 6 });
    if (preview) segmentation.getPreview(viewport).accept();
    segmentation.setOverwriteMode('none');
    toolGroup.setToolPassive('paint');
    toolGroup.setToolActive('stroke', { bindings: [{ mouseButton: 1 }] });
    toolUtilities.segmentation.setBrushSizeForToolGroup(ctx.toolGroupId, 5);
    segmentation.segmentIndex.setActiveSegmentIndex('mask', 1);
    try {
      const look = async () => {
        await wait(200);
        return [
          [256, 256],
          [180, 256],
          [256, 190],
        ].map((point) => colorAt(point as Point));
      };
      const [, alone] = await look();
      const before = pixels();

      dispatchMouseDownOnElement(element, [256, 150], 1);
      for (const y of [180, 230, 290, 340])
        dispatchMouseMoveOnDocument(element, [256, y], 1);
      const during = await look();
      const [both, neighbor, stroke] = during;

      expect(neighbor).toEqual(alone);
      expect(both).not.toEqual(neighbor);
      expect(both).not.toEqual(stroke);
      dispatchMouseUpOnDocument(element, [256, 340]);
      expect(await look()).toEqual(during);
      if (preview) {
        expect(segmentation.getPreview(viewport).accept()).toBe(true);
        expect(await look()).toEqual(during);
      }
      expect(history.undo(preview ? 2 : 1)).toBe(true);
      expect((await look())[0]).toEqual(alone);
      expect(pixels()).toEqual(before);
    } finally {
      segmentation.setOverwriteMode('all');
    }
  },
  20000
);

/** Give every free voxel of the shown image a label that no segment has, and
 * leave segment 1 alone on the layer. */
function labelTheRest() {
  segmentation.removeSegment('mask', 2);
  const imageId = ctx.viewport.getCurrentImageId();
  const { labelmaps, primaryLabelmapId } =
    segmentation.state.getSegmentation('mask').representationData.Labelmap;
  const layer = labelmaps[primaryLabelmapId];
  const shown = cache.getImage(
    layer.imageIds[layer.referencedImageIds.indexOf(imageId)]
  ).voxelManager;
  const size = shown.getScalarDataLength();
  for (let i = 0; i < size; i++)
    if (!shown.getAtIndex(i)) shown.setAtIndex(i, 9);
  segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
    'mask'
  );
  history.clear();
}
const unlisted = (values: number[]) =>
  values.flatMap((value, i) => (value === 9 ? i : []));
const byPreview = modes.flatMap((renderMode) =>
  [false, true].map((preview) => [renderMode, preview] as const)
);

// A mask can be loaded without a segment for each of its labels.
test.each(byPreview)(
  '%s erases the selected segment alone with overwriteMode none, preview %s',
  async (renderMode, preview) => {
    const { use, pixels } = await open(renderMode, {
      strategies: { paint: 'FILL_INSIDE_CIRCLE', erase: 'ERASE_INSIDE_CIRCLE' },
      preview,
    });
    const { element, viewport } = ctx;
    const accept = () => segmentation.getPreview(viewport)?.accept();
    mouseDrag(element, [160, 256], [350, 256], { steps: 6 });
    if (preview) expect(accept()).toBe(true);
    labelTheRest();
    const before = pixels();
    segmentation.setOverwriteMode('none');
    use('erase');
    try {
      const middle: Point = [256, 256];
      await expect.poll(() => isRed(colorAt(middle))).toBe(true);
      mouseDrag(element, [256, 150], [256, 350], { steps: 6 });
      await expect.poll(() => isRed(colorAt(middle))).toBe(false);
      if (preview) {
        expect(pixels()).toEqual(before);
        expect(accept()).toBe(true);
      }
      const after = pixels();
      expect(after).not.toEqual(before);
      expect(unlisted(after)).toEqual(unlisted(before));
      expect(history.undo(preview ? 2 : 1)).toBe(true);
      expect(pixels()).toEqual(before);
      await expect.poll(() => isRed(colorAt(middle))).toBe(true);
    } finally {
      segmentation.setOverwriteMode('all');
    }
  },
  20000
);

test.each(byPreview)(
  '%s paints over such labels and keeps them with overwriteMode none, preview %s',
  async (renderMode, preview) => {
    const { pixels } = await open(renderMode, { preview });
    const { element, viewport } = ctx;
    const accept = () => segmentation.getPreview(viewport)?.accept();
    const layers = () =>
      Object.keys(
        segmentation.state.getSegmentation('mask').representationData.Labelmap
          .labelmaps
      ).length;
    mouseDrag(element, [100, 420], [140, 420], { steps: 3 });
    if (preview) expect(accept()).toBe(true);
    labelTheRest();
    const before = pixels();
    const middle: Point = [256, 256];
    const own: Point = [120, 420];
    const beside: Point = [420, 100];
    segmentation.setOverwriteMode('none');
    try {
      // The pane draws the labels in a color of their own.
      await expect.poll(() => isGray(colorAt(middle))).toBe(false);
      const label = colorAt(middle);
      const segment = colorAt(own);
      expect(label).not.toEqual(segment);
      // Two layers of the same opacity mix, as for two segments that overlap.
      const showsBoth = () =>
        colorAt(middle).every(
          (value, i) => Math.abs(value - (label[i] + segment[i]) / 2) < 3
        );
      dispatchMouseDownOnElement(element, [200, 256], 1);
      dispatchMouseMoveOnDocument(element, [230, 256], 1);
      dispatchMouseMoveOnDocument(element, [300, 256], 1);
      // A proposal has a lighter color until Accept.
      const drawn = () =>
        preview ? colorAt(middle)[1] > label[1] : showsBoth();
      await expect.poll(drawn).toBe(true);
      dispatchMouseUpOnDocument(element, [300, 256]);
      if (preview) expect(accept()).toBe(true);
      expect(unlisted(pixels())).toEqual(unlisted(before));
      expect(layers()).toBe(2);
      await expect.poll(showsBoth).toBe(true);
      expect(colorAt(own)).toEqual(segment);
      expect(colorAt(beside)).toEqual(label);
      expect(history.undo(preview ? 2 : 1)).toBe(true);
      expect(pixels()).toEqual(before);
      expect(layers()).toBe(1);
      await expect.poll(() => colorAt(middle)).toEqual(label);
      expect(colorAt(own)).toEqual(segment);
    } finally {
      segmentation.setOverwriteMode('all');
    }
  },
  20000
);

test.each(
  modes.flatMap((renderMode) =>
    ['Undo', 'Redo'].map((name) => [renderMode, name] as const)
  )
)(
  '%s draws a proposal as before when an application makes %s fail',
  async (renderMode, name) => {
    await open(renderMode, { preview: true });
    const { element, viewport } = ctx;
    const undo = name === 'Undo';
    const middle: Point = [256, 256];
    const preview = () => segmentation.getPreview(viewport);
    const move = () =>
      segmentation.helpers.moveSegmentToPrivateLabelmap('mask', 1);
    let fails = false;
    const application = () =>
      history.push({
        restoreMemo() {
          if (fails) throw new Error('the application failed');
        },
      });
    const stroke = () =>
      mouseDrag(element, [160, 256], [350, 256], { steps: 6 });
    const isDrawn = () => !isGray(colorAt(middle));
    if (!undo) stroke();
    history.startGroupRecording();
    application();
    if (undo) stroke();
    move();
    if (!undo) preview().reject();
    // The last member of Redo has to be the one that fails.
    if (!undo) application();
    history.endGroupRecording();
    if (!undo) expect(history.undo()).toBe(true);
    await expect.poll(isDrawn).toBe(true);
    const color = colorAt(middle);

    fails = true;
    expect(() => (undo ? history.undo() : history.redo())).toThrow('failed');
    fails = false;
    // The pane draws again without asking for the proposal, as in a zoom.
    viewport.setZoom(viewport.getZoom() * 1.5);
    await renderAndWait(element, viewport);
    for (let n = 0; n < 5; n++) {
      await next();
      expect(colorAt(middle)).toEqual(color);
    }

    expect(preview().accept()).toBe(true);
    await expect.poll(() => isRed(colorAt(middle))).toBe(true);
  },
  20000
);

const drags = [
  ['vtkFrame', 'FILL_INSIDE_CIRCLE', 25, false],
  ['vtkFrame', 'FILL_INSIDE_CIRCLE', 25, true],
  ['vtkFrame', 'FILL_INSIDE_SPHERE', 20, false],
  ['canvasCpuSlice', 'FILL_INSIDE_CIRCLE', 25, false],
  ['canvasCpuSlice', 'FILL_INSIDE_SPHERE', 20, false],
] as const;
test.runIf(large).each(drags)(
  'time of a drag: %s %s with radius %i, preview %s',
  async (renderMode, strategy, radius, preview) => {
    await open(renderMode, {
      side: 512,
      sliceCount: 60,
      radius,
      strategies: { brush: strategy },
      preview,
    });
    const { element, viewport } = ctx;
    viewport.setImageIdIndex?.(30);
    await renderAndWait(element, viewport);
    const event: number[] = [];
    const frame: number[] = [];
    let point: Point = [120, 200];
    dispatchMouseDownOnElement(element, point, 1);
    for (let step = 1; step <= 40; step++) {
      point = [120 + (step % 20) * 14, 200 + Math.floor(step / 20) * 40];
      const drawn = new Promise((resolve) =>
        element.addEventListener(Core.Events.IMAGE_RENDERED, resolve, {
          once: true,
        })
      );
      const start = performance.now();
      dispatchMouseMoveOnDocument(element, point, 1);
      event.push(performance.now() - start);
      await drawn;
      frame.push(performance.now() - start);
      await next();
    }
    const start = performance.now();
    dispatchMouseUpOnDocument(element, point);
    const release = performance.now() - start;
    expect(history.canUndo).toBe(true);
    const round = (value: number) => +value.toFixed(1);
    const median = (list: number[]) =>
      round([...list].sort((a, b) => a - b)[list.length >> 1]);
    console.warn(
      'brush-cost',
      JSON.stringify({
        renderMode,
        strategy,
        preview,
        event: median(event),
        slowest: round(Math.max(...event)),
        frame: median(frame),
        release: round(release),
      })
    );
  },
  60000
);
