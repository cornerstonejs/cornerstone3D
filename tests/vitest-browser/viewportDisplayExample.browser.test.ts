import { describe, expect, test } from 'vitest';
import { cache, displaySetRegistry } from '@cornerstonejs/core';
import { destroy } from '@cornerstonejs/tools';
import { controls } from '../../packages/tools/examples/viewportDisplay/controls';
import { mountExample } from '../../packages/tools/examples/viewportDisplay/example';
import { mouseDrag } from './harness';

describe('offline display example', () => {
  test('uses the same scope for counts, SVG, editing and a per-phase preview', async () => {
    const root = document.createElement('div');
    root.style.width = '760px';
    root.innerHTML = controls;
    document.body.appendChild(root);
    const example = await mountExample(root);
    const control = (id: string) =>
      root.querySelector<HTMLInputElement>('[data-id="' + id + '"]');
    const left = control('left') as unknown as HTMLDivElement;
    const right = control('right') as unknown as HTMLDivElement;
    try {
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
      mouseDrag(right, [112, 185], [168, 200]);
      await expect.poll(() => control('accept').disabled).toBe(false);
      control('read-only').click();
      expect(control('accept').disabled).toBe(true);
      control('read-only').click();
      control('accept').click();
      expect(example.right.preview.pending).toBe(false);
      control('undo').click();
      expect(example.right.preview.pending).toBe(true);
      control('reject').click();
      expect(example.right.preview.pending).toBe(false);
    } finally {
      example.dispose();
      destroy();
      root.remove();
      cache.purgeCache();
      displaySetRegistry.clear();
    }
  });
});
