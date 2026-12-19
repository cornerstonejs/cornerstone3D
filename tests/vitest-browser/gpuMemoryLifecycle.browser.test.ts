import { afterEach, expect, test, vi } from 'vitest';
import {
  getGpuMemoryByKind,
  getGpuMemoryStatus,
  resetGpuMemoryLimit,
  resetRenderingCapabilities,
  setGpuMemoryLimit,
} from '@cornerstonejs/core';
import {
  createPlanarViewport,
  renderAndWait,
  type HarnessRenderMode,
} from './harness';

const limitBytes = 128 * 1024 * 1024;
afterEach(() => {
  resetGpuMemoryLimit();
  vi.restoreAllMocks();
  resetRenderingCapabilities({ clearStorage: true });
});

test.each(['native', 'mobile'])(
  'releases each canvas, render buffer, context and texture on teardown (%s profile)',
  async (profile) => {
    if (profile === 'mobile') {
      // Software WebGL skips GPU budgets. Exercise the mobile policy in CI
      // by substituting only the renderer name. All GL operations are real.
      const prototype = WebGL2RenderingContext.prototype;
      const read = prototype.getParameter;
      vi.spyOn(prototype, 'getParameter').mockImplementation(function (
        this: WebGL2RenderingContext,
        key: number
      ) {
        if (
          key === this.RENDERER ||
          key === 0x9246 /* UNMASKED_RENDERER_WEBGL */
        )
          return 'Adreno test profile';
        return read.call(this, key);
      });
      resetRenderingCapabilities({ clearStorage: true });
    }
    const baseline = getGpuMemoryByKind();
    const { pageBytes } = getGpuMemoryStatus();
    setGpuMemoryLimit({ bytes: limitBytes, hard: true });
    const modes: HarnessRenderMode[] = [
      'vtkFrame',
      'vtkCpuSlice',
      'vtkGpuVolumeSlice',
      'canvasCpuSlice',
    ];
    for (const renderMode of [...modes, ...modes]) {
      const ctx = await createPlanarViewport({
        renderMode,
        width: 256,
        height: 256,
      });
      try {
        await renderAndWait(ctx.element, ctx.viewport);
        const active = getGpuMemoryStatus();
        if (profile === 'mobile') expect(active.rendererClass).toBe('mobile');
        if (profile === 'mobile' || active.applies) {
          expect(active.hard).toBe(true);
          expect(active.limitBytes).toBe(limitBytes);
        }
        expect(active.pageBytes).toBeLessThan(limitBytes);
        if (renderMode.startsWith('vtk')) {
          expect(active.pageBytes).toBeGreaterThan(pageBytes);
        }
      } finally {
        ctx.cleanup();
      }
      expect(getGpuMemoryByKind(), renderMode).toEqual(baseline);
      expect(getGpuMemoryStatus().pageBytes, renderMode).toBe(pageBytes);
    }
  }
);
