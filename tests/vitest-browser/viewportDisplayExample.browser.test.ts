import { destroy, segmentation } from '@cornerstonejs/tools';
import { describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  resetInitialization,
  resetRenderingCapabilities,
} from '@cornerstonejs/core';
import {
  endWebGLBlock,
  startWebGLBlock,
} from '../../packages/core/src/utilities/webglAvailability';
import { controls } from '../../packages/tools/examples/viewportDisplay/controls';
import { mountExample } from '../../packages/tools/examples/viewportDisplay/example';
import { recordFrame } from './harness/recordFrame';
import { mouseDrag, renderAndWait } from './harness';

function addExampleRoot() {
  const root = document.createElement('div');
  root.style.width = '760px';
  root.innerHTML = controls;
  document.body.appendChild(root);
  return root;
}

function maskPixels(canvas: HTMLCanvasElement) {
  // Both the image and the measurement-free canvas are grey. Only the
  // labelmap uses green. A pending preview alone cannot prove it drew.
  const { width, height } = canvas;
  const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
  let colored = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 1] > data[i] + 20) colored++;
  }
  return colored;
}

function dispose(
  root: HTMLElement,
  example: Awaited<ReturnType<typeof mountExample>>
) {
  example.dispose();
  destroy();
  root.remove();
  cache.purgeCache();
  displaySetRegistry.clear();
}

describe('offline display example', () => {
  test.each([Enums.RenderBackends.GPU, Enums.RenderBackends.CPU])(
    '%s uses the same scope for counts, SVG, editing and a per-phase preview',
    async (backend) => {
      const root = addExampleRoot();
      const control = (id: string) =>
        root.querySelector<HTMLInputElement>('[data-id="' + id + '"]');
      const left = control('left') as unknown as HTMLDivElement;
      const right = control('right') as unknown as HTMLDivElement;
      // A split iPad pane can have a fractional size. Rounding to CSS or
      // device pixels moved otherwise identical brush strokes by one voxel.
      root.style.width = '960px';
      right.style.width = right.style.height = '410.265625px';
      const example = await mountExample(root, backend);
      const paintedPixels = () => maskPixels(example.rightViewport.getCanvas());
      try {
        const { width, height } = right.getBoundingClientRect();
        const center = example.rightViewport.canvasToWorld([
          width / 2,
          height / 2,
        ]);
        expect(center[0]).toBeCloseTo(31.5, 5);
        expect(center[1]).toBeCloseTo(31.5, 5);
        const point = example.rightViewport.worldToCanvas([31.5, 31.5, 2]);
        expect(point[0]).toBeCloseTo(width / 2, 5);
        expect(point[1]).toBeCloseTo(height / 2, 5);
        expect(control('left-group').valueAsNumber).toBe(10);
        expect(control('right-group').valueAsNumber).toBe(20);
        await expect
          .poll(() => left.querySelectorAll('canvas').length)
          .toBeGreaterThan(0);
        mouseDrag(left, [110, 145], [190, 145]);
        await expect
          .poll(() => left.querySelectorAll('svg line').length)
          .toBeGreaterThan(0);
        expect(control('left-count').textContent).toBe('1');
        expect(control('right-count').textContent).toBe('0');
        expect(right.querySelectorAll('svg line')).toHaveLength(0);
        control('share').click();
        await expect
          .poll(() => right.querySelectorAll('svg line').length)
          .toBeGreaterThan(0);
        expect(control('right-count').textContent).toBe('1');
        control('share').click();
        await expect
          .poll(() => right.querySelectorAll('svg line').length)
          .toBe(0);
        control('right-group').value = '10';
        control('right-group').dispatchEvent(new Event('input'));
        await expect
          .poll(() => right.querySelectorAll('svg line').length)
          .toBeGreaterThan(0);
        control('brush').click();
        expect(paintedPixels()).toBe(0);
        mouseDrag(right, [112, 185], [168, 200]);
        await expect.poll(() => control('accept').disabled).toBe(false);
        try {
          await expect.poll(paintedPixels).toBeGreaterThan(0);
        } finally {
          recordFrame(backend + '-preview', example.rightViewport);
        }
        // The first frame with the mask can hold a part of the stroke only.
        await renderAndWait(right, example.rightViewport);
        const painted = paintedPixels();
        control('read-only').click();
        expect(control('accept').disabled).toBe(true);
        control('read-only').click();
        control('accept').click();
        expect(!!segmentation.getPreview(example.rightViewport)).toBe(false);
        await expect.poll(paintedPixels).toBe(painted);
        control('right-eye').click();
        await expect.poll(paintedPixels).toBe(0);
        control('right-eye').click();
        await expect.poll(paintedPixels).toBe(painted);
        control('undo').click();
        expect(!!segmentation.getPreview(example.rightViewport)).toBe(true);
        await expect.poll(paintedPixels).toBe(painted);
        control('reject').click();
        expect(!!segmentation.getPreview(example.rightViewport)).toBe(false);
        await expect.poll(paintedPixels).toBe(0);
        expect(control('redo').disabled).toBe(true);
        control('undo').click();
        expect(control('accept').disabled).toBe(false);
        await expect.poll(paintedPixels).toBe(painted);
        control('redo').click();
        expect(control('accept').disabled).toBe(true);
        await expect.poll(paintedPixels).toBe(0);
        control('undo').click();
        control('accept').click();
        expect(segmentation.getPreview(example.rightViewport)).toBeUndefined();
        await expect.poll(paintedPixels).toBe(painted);
      } finally {
        dispose(root, example);
      }
    }
  );

  test('a preview drawn during a WebGL wait survives recovery in the same pane', async () => {
    resetInitialization();
    resetRenderingCapabilities();
    startWebGLBlock(Date.now() + 60_000, 'cooldown');
    const root = addExampleRoot();
    let example: Awaited<ReturnType<typeof mountExample>>;
    try {
      example = await mountExample(root);
      const viewport = example.rightViewport;
      const draws = () => viewport.getRenderPlan().map((layer) => layer.draw);
      const pixels = () => maskPixels(viewport.getCanvas());
      const control = (name: string) =>
        root.querySelector<HTMLElement>('[data-id="' + name + '"]');
      await expect.poll(draws).toEqual(['canvas', 'canvas']);
      control('brush').click();
      mouseDrag(control('right') as HTMLDivElement, [112, 185], [168, 200]);
      await expect.poll(pixels).toBeGreaterThan(0);
      const preview = segmentation.getPreview(viewport);
      expect(preview).toBeDefined();
      endWebGLBlock('cooldown');
      await expect.poll(draws).toEqual(['webgl', 'webgl']);
      await expect.poll(pixels).toBeGreaterThan(0);
      // A handle captured before the renderer changed must still act on
      // that same draft. A replacement draft would refuse this operation.
      expect(preview.reject()).toBe(true);
      expect(segmentation.getPreview(viewport)).toBeUndefined();
      await expect.poll(pixels).toBe(0);
    } finally {
      endWebGLBlock('cooldown');
      if (example) dispose(root, example);
      else root.remove();
      resetInitialization();
      resetRenderingCapabilities();
    }
  });
});
