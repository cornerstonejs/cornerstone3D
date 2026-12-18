import { expect, test, vi } from 'vitest';
import {
  Enums,
  RenderingEngine,
  displaySetRegistry,
  utilities,
} from '@cornerstonejs/core';
import { LengthTool, annotation } from '@cornerstonejs/tools';
import { setupTools, mouseDrag, renderAndWait } from './harness';

test('an empty pane ignores a Length drag and immediately works when an image arrives', async () => {
  const ctx = await setupTools({
    tools: [LengthTool],
    activeTool: LengthTool.toolName,
    viewport: { skipDisplaySets: true, width: 300, height: 300 },
  });
  try {
    const { element, viewport, imageIds, displaySetId } = ctx;
    const lengths = () =>
      annotation.state.getAnnotations({ toolName: 'Length' });
    mouseDrag(element, [110, 100], [190, 100]);
    await new Promise(requestAnimationFrame);
    expect(lengths()).toHaveLength(0);
    displaySetRegistry.add(displaySetId, { imageIds });
    await viewport.setDisplaySets({ displaySetId });
    await renderAndWait(element, viewport);
    const visible = () =>
      element.querySelectorAll('svg line[data-id$="-line"]').length;
    mouseDrag(element, [100, 120], [180, 120]);
    await expect.poll(visible).toBe(1);
    viewport.setZoom(1.4);
    await renderAndWait(element, viewport);
    mouseDrag(element, [106, 178], [190, 178]);
    await expect.poll(visible).toBe(2);
    expect(lengths()).toHaveLength(2);
    for (const ann of lengths()) {
      const cached = Object.values(ann.data.cachedStats)[0] as {
        length: number;
      };
      expect(cached.length).toBeGreaterThan(0);
    }
  } finally {
    ctx.cleanup();
  }
});

test('the live annotation reads the Length that the tool measured', async () => {
  const ctx = await setupTools({
    tools: [LengthTool],
    activeTool: LengthTool.toolName,
    viewport: { width: 300, height: 300 },
  });
  try {
    const { element, viewport } = ctx;
    await renderAndWait(element, viewport);
    mouseDrag(element, [100, 120], [180, 120]);
    const [record] = annotation.state.getAnnotations({ toolName: 'Length' });
    const line = annotation.get(record.annotationUID);
    await expect.poll(() => line?.getMeasurements().length).toBe(1);
    const [[targetId, stored]] = Object.entries(record.data.cachedStats) as [
      string,
      { length: number; unit: string },
    ][];
    const [result] = line.getMeasurements();
    expect(result).toEqual({
      toolName: 'Length',
      targetId,
      length: stored.length,
      unit: stored.unit,
    });
    expect(line.getMeasurements({ viewport })).toEqual([result]);
    expect(line.toolName).toBe('Length');

    // Moving an end measures the line again.
    mouseDrag(element, [180, 120], [220, 120]);
    await expect
      .poll(() => line.getMeasurements()[0]?.length)
      .toBeGreaterThan(result.length);
    expect(Object.isFrozen(line.getMeasurements()[0])).toBe(true);
  } finally {
    ctx.cleanup();
  }
});

test('hydrate warns when two rendering engines share the viewport id', async () => {
  const ctx = await setupTools({
    tools: [LengthTool],
    viewport: { width: 200, height: 200 },
  });
  const element = document.createElement('div');
  element.style.cssText = 'width:200px;height:200px';
  document.body.append(element);
  const other = new RenderingEngine('hydrate-second-engine');
  const log = utilities.logger.toolsLog.getLogger('tools.base.AnnotationTool');
  const warn = vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  try {
    const { viewport } = ctx;
    other.enableElement({
      element,
      viewportId: viewport.id,
      type: Enums.ViewportType.PLANAR,
    });
    const points = [
      viewport.canvasToWorld([50, 50]),
      viewport.canvasToWorld([150, 50]),
    ];
    expect(LengthTool.hydrate(viewport.id, points)).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain(viewport.id);
    expect(LengthTool.hydrate(viewport, points)?.annotationUID).toBeTruthy();
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
    other.destroy();
    element.remove();
    ctx.cleanup();
  }
});
