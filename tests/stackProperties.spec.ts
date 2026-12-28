import type { PlanarViewport } from '@cornerstonejs/core';
import { expect } from '@playwright/test';
import { test } from 'playwright-test-coverage';
import {
  visitExample,
  checkForCanvasSnapshot,
  screenShotPaths,
} from './utils/index';

test.beforeEach(async ({ page }) => {
  await visitExample(page, 'stackProperties');
});

test.describe('Stack Properties', async () => {
  test('should display the next image.', async ({ page }) => {
    await page.getByRole('button', { name: 'Next Image' }).click();
    await checkForCanvasSnapshot(
      page,
      ".cornerstone-canvas",
      screenShotPaths.stackProperties.nextImage
    );
  });

  test('should display the previous image.', async ({ page }) => {
    await page.getByRole('button', { name: 'Next Image' }).click();
    await page.getByRole('button', { name: 'Previous Image' }).click();
    await checkForCanvasSnapshot(
      page,
      ".cornerstone-canvas",
      screenShotPaths.stackProperties.previousImage
    );
  });

  test('should add properties only for the current image.', async ({
    page,
  }) => {
    await page
      .getByRole('button', { name: 'Add Properties only for current imageID' })
      .click();
    await checkForCanvasSnapshot(
      page,
      ".cornerstone-canvas",
      screenShotPaths.stackProperties.propertiesAddedForCurrentImage
    );
    await page.getByRole('button', { name: 'Next Image' }).click();
    await checkForCanvasSnapshot(
      page,
      '.cornerstone-canvas',
      screenShotPaths.stackProperties.propertiesAreSameForNextImage
    );
  });

  test('should remove current imageId properties.', async ({ page }) => {
    await page
      .getByRole('button', { name: 'Add Properties only for current imageID' })
      .click();
    await page.getByRole('button', { name: 'Next Image' }).click();
    // The current image is the one on display, and the next one has to load.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const viewport = window.cornerstone
            .getRenderingEngine('myRenderingEngine')
            .getViewport<PlanarViewport>('CT_STACK');

          return viewport.getImageIds().indexOf(viewport.getCurrentImageId());
        })
      )
      .toBe(1);
    await page
      .getByRole('button', { name: 'Add Properties only for current imageID' })
      .click();
    await page
      .getByRole('button', { name: 'Remove current imageId Properties' })
      .click();
    await checkForCanvasSnapshot(
      page,
      ".cornerstone-canvas",
      screenShotPaths.stackProperties.propertiesRemovedForCurrentImage
    );
    await page.getByRole('button', { name: 'Previous Image' }).click();
    await checkForCanvasSnapshot(
      page,
      '.cornerstone-canvas',
      screenShotPaths.stackProperties.propertiesAreSameForPreviousImage
    );
  });

  test('should reset to default viewport properties.', async ({ page }) => {
    await page
      .getByRole('button', { name: 'Add Properties only for current imageID' })
      .click();
    await page.getByRole('button', { name: 'Reset to metadata' }).click();
    await page
      .getByRole('button', { name: 'Reset to Default Viewport Properties' })
      .click();
    await checkForCanvasSnapshot(
      page,
      ".cornerstone-canvas",
      screenShotPaths.stackProperties.resetToDefaultViewportProperties
    );
  });

  test('should reset to metadata.', async ({ page }) => {
    await page
      .getByRole('button', { name: 'Add Properties only for current imageID' })
      .click();
    await page.getByRole('button', { name: 'Reset to metadata' }).click();
    await checkForCanvasSnapshot(
      page,
      ".cornerstone-canvas",
      screenShotPaths.stackProperties.resetMetadata
    );
  });
});
