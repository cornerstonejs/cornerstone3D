import { expect, test } from 'vitest';
import { imageLoader, utilities } from '@cornerstonejs/core';
import {
  BrushTool,
  context,
  Enums,
  segmentation,
  unload,
} from '@cornerstonejs/tools';
import { mouseDrag, setupTools } from './harness';

test('overwriting occupied pixels rechecks locks, including after a segment ID is reused', async () => {
  const ctx = await setupTools({
    tools: [BrushTool],
    activeTool: BrushTool.toolName,
  });
  const segmentationId =
    'test:brush:owner:segment:replacement:1.2.840.10008.3.1.2.3.4.5';
  const { element, imageIds, viewport } = ctx;
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  const install = () => {
    const images = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
    const pixels = images[0].voxelManager.getScalarData() as Uint8Array;
    // Segment 2 is stored as 8 and holds the whole first image.
    pixels.fill(8);
    segmentation.addSegmentations([
      {
        segmentationId,
        segments: { 1: {}, 2: {}, 3: {} },
        representation: {
          type: Enums.SegmentationRepresentations.Labelmap,
          data: {
            labelmaps: {
              only: {
                labelmapId: 'only',
                storageKind: 'stack',
                imageIds: images.map((image) => image.imageId),
                referencedImageIds: imageIds,
              },
            },
            primaryLabelmapId: 'only',
            segmentBindings: {
              1: { labelmapId: 'only', labelValue: 7 },
              2: { labelmapId: 'only', labelValue: 8 },
              3: { labelmapId: 'only', labelValue: 9 },
            },
          },
        },
      },
    ]);
    context
      .forViewport(viewport)
      .configure({ activeSegmentationId: segmentationId });
    segmentation.segmentIndex.setActiveSegmentIndex(segmentationId, 1);
    const painted = () => pixels.filter((value) => value === 7).length;
    return { item: segmentation.get(segmentationId).segment(2), painted };
  };
  const stroke = () => mouseDrag(element, [180, 200], [220, 200], { steps: 4 });
  try {
    ctx.toolGroup.setToolConfiguration(BrushTool.toolName, { brushSize: 4 });
    const { item, painted } = install();
    stroke();
    const size = painted();
    expect(size).toBeGreaterThan(20);
    expect(history.undo()).toBe(true);
    expect(painted()).toBe(0);
    item.lock();
    stroke();
    expect(painted()).toBe(0);
    item.unlock();
    stroke();
    expect(painted()).toBe(size);
    unload({ segmentationId });
    const other = install();
    other.item.lock();
    stroke();
    expect(other.painted()).toBe(0);
    other.item.unlock();
    stroke();
    expect(other.painted()).toBe(size);
  } finally {
    history.clear();
    ctx.cleanup();
  }
});
