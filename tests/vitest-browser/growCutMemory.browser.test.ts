import { afterEach, expect, test } from 'vitest';
import { cache, imageLoader, metaData, utilities } from '@cornerstonejs/core';
import {
  context,
  Enums,
  RegionSegmentPlusTool,
  RegionSegmentTool,
  segmentation,
} from '@cornerstonejs/tools';
import {
  dispatchMouseDownOnElement,
  dispatchMouseMoveOnDocument,
  dispatchMouseUpOnDocument,
  mouseClick,
  mouseMove,
  renderAndWait,
  setupTools,
  type ToolsContext,
} from './harness';

// The region tools compute on helper volumes. This runs them with the mouse on
// a real WebGPU device, on a series that makes a volume and on one that does
// not, and looks at what stays in the cache.

const history = utilities.HistoryMemo.DefaultHistoryMemo;
let ctx: ToolsContext;
let removeProvider: () => void;

afterEach(() => {
  history.clear();
  ctx?.cleanup();
  removeProvider?.();
  removeProvider = undefined;
});

const held = () => ({
  volumes: cache.getVolumes().map(({ volumeId }) => volumeId),
  bytes: cache.getCacheSize(),
});

/** Moves the last slice, so that the series makes no regular volume. */
function displaceLastSlice(sliceCount: number) {
  let reading = false;
  const provider = (type: string, imageId: string) => {
    if (reading || type !== 'imagePlaneModule') return;
    reading = true;
    try {
      const plane = metaData.get(type, imageId);
      const [x, y, z] = plane?.imagePositionPatient ?? [];
      if (z === sliceCount - 1)
        return { ...plane, imagePositionPatient: [x, y, z + 7] };
    } finally {
      reading = false;
    }
  };
  metaData.addProvider(provider, 20000);
  removeProvider = () => metaData.removeProvider(provider);
}

test.for([
  { Tool: RegionSegmentTool, regular: true },
  { Tool: RegionSegmentTool, regular: false },
  { Tool: RegionSegmentPlusTool, regular: true },
  { Tool: RegionSegmentPlusTool, regular: false },
])(
  '$Tool.toolName leaves its result only, regular series $regular',
  async ({ Tool, regular }, { skip }) => {
    if (!(await navigator.gpu?.requestAdapter()))
      return skip('No WebGPU adapter available');
    const sliceCount = 6;
    if (!regular) displaceLastSlice(sliceCount);
    ctx = await setupTools({
      tools: [Tool],
      viewport: {
        width: 256,
        height: 256,
        stack: { sliceCount, barStart: 28, barWidth: 8 },
      },
    });
    const { element, viewport, imageIds, toolGroup } = ctx;
    await Promise.all(imageIds.map((id) => imageLoader.loadAndCacheImage(id)));
    const masks = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
    segmentation.addSegmentations([
      {
        segmentationId: 'mask',
        segments: { 1: {} },
        representation: {
          type: Enums.SegmentationRepresentations.Labelmap,
          data: {
            imageIds: masks.map(({ imageId }) => imageId),
            referencedImageIds: imageIds,
          },
        },
      },
    ]);
    context.forViewport(viewport).configure({ activeSegmentationId: 'mask' });
    segmentation.segmentIndex.setActiveSegmentIndex('mask', 1);
    toolGroup.setToolConfiguration(Tool.toolName, { mouseStabilityDelay: 20 });
    toolGroup.setToolActive(Tool.toolName, {
      bindings: [{ mouseButton: Enums.MouseBindings.Primary }],
    });
    await renderAndWait(element, viewport);
    history.clear();
    const painted = () =>
      masks.map(
        ({ voxelManager }) =>
          (voxelManager.getScalarData() as Uint8Array).filter(Boolean).length
      );
    const total = () => painted().reduce((sum, count) => sum + count);
    // The middle of the bar.
    const at: [number, number] = [128, 128];
    const use = async () => {
      if (Tool === RegionSegmentTool) {
        dispatchMouseDownOnElement(element, at, 1);
        // The first move delivers the press. The tool listens to the drag once
        // it has checked the target.
        dispatchMouseMoveOnDocument(element, [140, 128], 1);
        await new Promise(requestAnimationFrame);
        dispatchMouseMoveOnDocument(element, [176, 128], 1);
        dispatchMouseUpOnDocument(element, [176, 128]);
        return;
      }
      mouseMove(element, at);
      await expect.poll(() => element.style.cursor).toBe('copy');
      mouseClick(element, at);
    };

    await use();
    await expect.poll(total, { timeout: 5000 }).toBeGreaterThan(0);
    const tool = toolGroup.getToolInstance(Tool.toolName);
    await expect.poll(() => tool['running']).toBeUndefined();
    // A series without a volume keeps the result on the slice that shows.
    expect(painted().filter(Boolean).length > 1).toBe(regular);
    // The region follows the bar of 8 columns, not the circle or the pane.
    const [frame] = masks.filter((_, k) => painted()[k]);
    const pixels = frame.voxelManager.getScalarData() as Uint8Array;
    const outside = pixels.filter(
      (value, i) => value && (i % 64 < 27 || i % 64 > 36)
    );
    expect(outside.length).toBe(0);

    // The source volume of a regular series is shared, and stays.
    const after = held();
    expect(after.volumes.length).toBe(regular ? 2 : 0);
    for (let n = 0; n < 3; n++) {
      tool.expand();
      await expect.poll(() => tool['running']).toBeDefined();
      await expect
        .poll(() => tool['running'], { timeout: 5000 })
        .toBeUndefined();
      expect(held()).toEqual(after);
    }

    while (history.canUndo) history.undo();
    expect(total()).toBe(0);
    history.redo();
    expect(total()).toBeGreaterThan(0);
    expect(held()).toEqual(after);
  }
);
