import type { PlanarViewport } from '@cornerstonejs/core';
import { expect, type Page } from '@playwright/test';
import { checkForCanvasSnapshot, getVisibleViewportCanvas } from './index';
import { wheelOverCanvas } from './wheelOverCanvas';

/** Exercise each plane even when the example wraps to a second or third row.
 * Check every gesture before a baseline can be recorded for an idle pane. */
export async function manipulateAndScreenshotAll(
  page: Page,
  paths: { axial: string; sagittal: string; oblique: string }
) {
  const gestures = [
    { ticks: 3, x: 0.3, y: 0.3, zoom: -60, dx: 40, dy: 20 },
    { ticks: 5, x: 0.7, y: 0.7, zoom: -40, dx: -30, dy: -25 },
    { ticks: -2, x: 0.6, y: 0.4, zoom: 50, dx: 10, dy: 35 },
  ];
  for (const [index, { ticks, x, y, zoom, dx, dy }] of gestures.entries()) {
    const canvas = getVisibleViewportCanvas(page, index);
    await canvas.scrollIntoViewIfNeeded();
    const box = await canvas.boundingBox();
    if (!box) throw new Error('Canvas element is not visible');
    const viewport = await canvas.evaluateHandle((node) => {
      const id = node
        .closest('[data-viewport-uid]')
        .getAttribute('data-viewport-uid');
      return window.cornerstone
        .getRenderingEngine('myRenderingEngine')
        .getViewport<PlanarViewport>(id);
    });
    const slice = () => viewport.evaluate((v) => v.getCurrentImageIdIndex());
    const scale = () => viewport.evaluate((v) => v.getScale());
    const center = () =>
      viewport.evaluate((v) =>
        v.canvasToWorld([v.element.clientWidth / 2, v.element.clientHeight / 2])
      );
    const centerX = box.x + box.width / 2;
    const centerY = box.y + box.height / 2;
    const initial = await slice();
    await page.mouse.move(centerX, centerY);
    for (let i = 0; i < Math.abs(ticks); i++) {
      await wheelOverCanvas(canvas, Math.sign(ticks) * 120);
      await page.waitForTimeout(100);
    }
    await expect
      .poll(slice, { message: 'scroll pane ' + index })
      .not.toEqual(initial);
    const scrolled = await scale();
    const sx = box.x + box.width * x;
    const sy = box.y + box.height * y;
    await page.mouse.move(sx, sy);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(sx, sy + zoom, { steps: 10 });
    await page.mouse.up({ button: 'right' });
    await expect
      .poll(scale, { message: 'zoom pane ' + index })
      .not.toEqual(scrolled);
    const zoomed = await center();
    await page.mouse.move(centerX, centerY);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(centerX + dx, centerY + dy, { steps: 10 });
    await page.mouse.up({ button: 'middle' });
    await expect
      .poll(center, { message: 'pan pane ' + index })
      .not.toEqual(zoomed);
    await viewport.dispose();
  }
  await checkForCanvasSnapshot(page, '', paths.axial, 0);
  await checkForCanvasSnapshot(page, '', paths.sagittal, 1);
  await checkForCanvasSnapshot(page, '', paths.oblique, 2);
}
