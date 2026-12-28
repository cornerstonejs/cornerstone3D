import { afterEach, expect, test } from 'vitest';
import {
  Enums,
  getEffectiveRenderBackend,
  setTextureMode,
} from '@cornerstonejs/core';
import {
  createPlanarViewport,
  type PlanarViewportContext,
  renderAndWait,
} from './harness';

const mounts: PlanarViewportContext[] = [];
afterEach(() => {
  while (mounts.length) mounts.pop().cleanup();
  setTextureMode('auto');
});

async function mount(name: string) {
  const ctx = await createPlanarViewport({
    renderMode: 'vtkCpuSlice',
    stack: { name },
    width: 128,
    height: 128,
  });
  mounts.push(ctx);
  // The harness normally pins a backend for path-specific checks.
  await ctx.viewport.setDisplaySets({
    displaySetId: ctx.displaySetId,
    options: {
      orientation: Enums.OrientationAxis.AXIAL,
      initialImageIdIndex: 2,
    },
  });
  await renderAndWait(ctx.element, ctx.viewport);
  return ctx;
}

function readBar(ctx: PlanarViewportContext) {
  const canvas = ctx.viewport.getCanvas();
  const pixels = canvas
    .getContext('2d')
    .getImageData(0, canvas.height / 2, canvas.width, 1).data;
  return Array.from(pixels)
    .filter((_, i) => i % 4 === 0)
    .map((v) => v > 128);
}

test('automatic rendering recovers after a late WebGL restore while another engine stays on the GPU', async () => {
  const a = await mount('recover');
  const b = await mount('independent');
  const gb = () => b.viewport.getRenderPlan()[0]?.draw;
  const ga = () => a.viewport.getRenderPlan()[0]?.draw;
  expect(ga()).toBe('webgl');
  expect(gb()).toBe('webgl');
  const baseline = readBar(a);
  expect(baseline).toContain(true);
  expect(baseline).toContain(false);
  const window = a.renderingEngine
    .getOffscreenMultiRenderWindow(a.viewportId)
    .getOpenGLRenderWindow();
  const gl = window.get3DContext();
  const ext = gl.getExtension('WEBGL_lose_context');
  expect(ext).toBeTruthy();
  const restore = ext.restoreContext.bind(ext);
  const request = ext.restoreContext;
  ext.restoreContext = () => {};
  try {
    ext.loseContext();
    await expect.poll(ga, { timeout: 6000 }).toBe('canvas');
    expect(gb()).toBe('webgl');
    expect(
      getEffectiveRenderBackend('auto', b.viewport.renderingEngineId)
    ).toBe('gpu');
    await renderAndWait(a.element, a.viewport);
    expect(readBar(a)).toEqual(baseline);
  } finally {
    ext.restoreContext = request;
    if (gl.isContextLost()) restore();
  }
  await expect.poll(ga, { timeout: 5000 }).toBe('webgl');
  await renderAndWait(a.element, a.viewport);
  expect(readBar(a)).toEqual(baseline);
  expect(gb()).toBe('webgl');
}, 18000);

test('changing texture storage preserves framing, image pixels and a per-mount preference', async () => {
  const a = await mount('texture');
  const b = await mount('pin');
  await b.viewport.setDisplaySets({
    displaySetId: b.displaySetId,
    options: { orientation: Enums.OrientationAxis.AXIAL, textureMode: '2d' },
  });
  a.viewport.setViewState({ flipHorizontal: true });
  await renderAndWait(a.element, a.viewport);
  const state = a.viewport.getViewState();
  const bar = readBar(a);
  expect(bar).toContain(true);
  for (const mode of ['3d', '2d', 'auto'] as const) {
    setTextureMode(mode);
    await expect
      .poll(() => a.viewport.getRenderPlan()[0]?.reslice === 'texture3d')
      .toBe(mode === '3d');
    await renderAndWait(a.element, a.viewport);
    expect(b.viewport.getRenderPlan()[0]?.reslice).not.toBe('texture3d');
    expect(a.viewport.getViewState()).toEqual(state);
    expect(readBar(a)).toEqual(bar);
  }
});
