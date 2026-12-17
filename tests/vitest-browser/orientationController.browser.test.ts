import { expect, test } from 'vitest';
import {
  Enums,
  init,
  getVolume3DTargetFpsSnapshot,
  setVolume3DTargetFps,
  type VolumeViewport3D,
} from '@cornerstonejs/core';
import {
  OrientationControllerTool,
  TrackballRotateTool,
} from '@cornerstonejs/tools';
import { createStudy } from '../../packages/tools/examples/viewportDisplay/createStudy';
import { setupTools, renderAndWait } from './harness';
import {
  dispatchMouseDownOnElement,
  dispatchMouseMoveOnDocument,
  dispatchMouseUpOnDocument,
} from './harness/tools';

test('the orientation marker follows the reduced and restored 3D draw area on a shared context', async () => {
  init({ rendering: { webGlContextCount: 1 } });
  const name = OrientationControllerTool.toolName;
  const ctx = await setupTools({
    tools: [OrientationControllerTool, TrackballRotateTool],
    activeTool: TrackballRotateTool.toolName,
    viewport: { renderMode: 'vtkGpuVolumeSlice', width: 300, height: 300 },
  });
  const { renderingEngine: engine, toolGroup } = ctx;
  const study = createStudy();
  const element = document.createElement('div');
  element.style.cssText = 'width:500px;height:500px';
  document.body.appendChild(element);
  const id = 'test-3d';
  try {
    engine.enableElement({
      viewportId: id,
      element,
      type: Enums.ViewportType.VOLUME_3D,
    });
    const threeD = engine.getViewport<VolumeViewport3D>(id);
    await threeD.setDisplaySets({
      displaySetId: study.displaySetId,
      options: { role: 'source' },
    });
    setVolume3DTargetFps(id, 60, engine.id);
    const snapshot = () => getVolume3DTargetFpsSnapshot(id, engine.id);
    await renderAndWait(element, threeD);
    toolGroup.addViewport(id, engine.id);
    toolGroup.setToolEnabled(name);
    const tool = toolGroup.getToolInstance(name) as InstanceType<
      typeof OrientationControllerTool
    >;
    expect(tool.hasOrientationMarker(id)).toBe(false);
    toolGroup.removeViewports(engine.id, ctx.viewportId);
    await expect
      .poll(() => tool.hasOrientationMarker(id), {
        timeout: OrientationControllerTool.ADD_MARKER_DELAY_MS + 4000,
      })
      .toBe(true);
    expect(tool.hasOrientationMarker(ctx.viewportId)).toBe(false);

    const shared = engine.getOffscreenMultiRenderWindow(id);
    expect(shared).toBe(engine.getOffscreenMultiRenderWindow(ctx.viewportId));
    const renderers = () => shared.getRenderers();
    const marker = () =>
      renderers().find((r) => r.id.startsWith(id + '::orientation-controller-'))
        ?.renderer;
    const region = () => Array.from(shared.getRenderer(id).getViewport());
    await renderAndWait(element, threeD);
    const full = region();
    expect(Array.from(marker().getViewport())).toEqual(full);
    const peer = ctx.viewport.getCanvas();
    await renderAndWait(ctx.element, ctx.viewport);
    const before = peer.toDataURL();
    dispatchMouseDownOnElement(element, [250, 250], 1);
    dispatchMouseMoveOnDocument(element, [310, 250], 1);
    await renderAndWait(element, threeD);
    expect(snapshot().interacting).toBe(true);
    expect(snapshot().scale).toBeLessThan(1);
    expect(region()[2]).toBeLessThan(full[2]);
    expect(Array.from(marker().getViewport())).toEqual(region());
    dispatchMouseUpOnDocument(element, [310, 250]);
    await expect.poll(region).toEqual(full);
    expect(snapshot().interacting).toBe(false);
    expect(Array.from(marker().getViewport())).toEqual(full);
    await renderAndWait(ctx.element, ctx.viewport);
    expect(peer.toDataURL() === before).toBe(true);
    toolGroup.setToolDisabled(name);
    expect(marker()).toBeUndefined();
    expect(tool.hasOrientationMarker(id)).toBe(false);
  } finally {
    ctx.cleanup();
    study.dispose();
    element.remove();
  }
}, 15000);
