import type { PlanarViewport } from '@cornerstonejs/core';
import { expect } from '@playwright/test';
import { test } from 'playwright-test-coverage';
import {
  visitExample,
  checkForCanvasSnapshot,
  screenShotPaths,
  getVisibleViewportCanvas,
} from './utils/index';

test.beforeEach(async ({ page }) => {
  await visitExample(page, 'mprReformat', { delay: 2000 });
});

test.describe('MPR Reformat Visual Tests', () => {
  test('should match screenshot before interaction', async ({ page }) => {
    // Take screenshot before reformat
    await checkForCanvasSnapshot(
      page,
      '',
      screenShotPaths.mprReformat.beforeReformat,
      [0, 1, 2]
    );

    // Click the reformat button
    await page.click('button:has-text("Set orientation reformat")');

    // Wait for reformat to complete
    await page.waitForTimeout(2000);

    // Take screenshot after reformat
    await checkForCanvasSnapshot(
      page,
      '',
      screenShotPaths.mprReformat.afterReformat,
      [0, 1, 2]
    );
  });

  test('should match screenshot after interaction', async ({ page }) => {
    const firstCanvas = getVisibleViewportCanvas(page, 0);

    // Click the reformat button
    await page.click('button:has-text("Set orientation reformat")');

    // Wait for reformat to complete
    await page.waitForTimeout(2000);

    // Take screenshot after reformat
    await checkForCanvasSnapshot(
      page,
      '',
      screenShotPaths.mprReformat.afterReformat,
      [0, 1, 2]
    );

    // A crosshair move in the axial pane must change both linked planes.
    // Click the canvas coordinates directly, even when an SVG line overlays it.
    const linkedSlices = () =>
      page.evaluate(() => {
        const engine =
          window.cornerstone.getRenderingEngine('myRenderingEngine');
        return ['CT_SAGITTAL', 'CT_CORONAL'].map((id) =>
          engine.getViewport<PlanarViewport>(id).getCurrentImageIdIndex()
        );
      });
    await firstCanvas.scrollIntoViewIfNeeded();
    const box = await firstCanvas.boundingBox();
    if (!box) throw new Error('Axial canvas is not visible');
    for (const offset of [100, 200]) {
      const before = await linkedSlices();
      await page.mouse.click(box.x + offset, box.y + offset);
      await expect
        .poll(async () =>
          (await linkedSlices()).every((value, i) => value !== before[i])
        )
        .toBe(true);
    }

    // Verify the reformat is maintained after interaction
    await checkForCanvasSnapshot(
      page,
      '',
      screenShotPaths.mprReformat.afterInteraction,
      [0, 1, 2]
    );
  });
});
