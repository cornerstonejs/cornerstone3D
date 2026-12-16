import type { PlanarViewport } from '@cornerstonejs/core';
import { expect, test } from '@playwright/test';
import {
  createExampleUrl,
  checkForCanvasSnapshot,
  expectViewportRuntime,
  screenShotPaths,
} from '../utils/index';

import {
  compareViewportPixels,
  countContentPixels,
  readViewportPixels,
} from '../utils/viewportPixels';

const EXAMPLE = 'genericStackAPI';
const SETTLE_MS = 5000;

function navigateToExample(
  params?: Record<string, string>,
  options: {
    settleMs?: number;
    waitForCanvas?: boolean;
    waitForNetworkIdle?: boolean;
  } = {}
) {
  return async ({ page }) => {
    const {
      settleMs = SETTLE_MS,
      waitForCanvas = true,
      waitForNetworkIdle = false,
    } = options;
    const url = createExampleUrl(EXAMPLE + '.html');

    if (params) {
      for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(key, value);
      }
    }

    await page.goto(url.toString());
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('div#content', {
      state: 'visible',
      timeout: 30000,
    });

    if (waitForCanvas) {
      await page.waitForSelector('#content canvas:visible', {
        state: 'visible',
        timeout: 30000,
      });
    }

    if (waitForNetworkIdle) {
      await page.waitForLoadState('networkidle');
    }

    if (settleMs > 0) {
      await page.waitForTimeout(settleMs);
    }
  };
}

function createStackAPITests(
  mode: string,
  paths: {
    setVoi: string;
    nextImage: string;
    flipH: string;
    rotate: string;
    invert: string;
    reset: string;
  }
) {
  test(`should set VOI range (${mode})`, async ({ page }) => {
    await page.getByRole('button', { name: 'Set VOI Range' }).click();
    await checkForCanvasSnapshot(page, '', paths.setVoi, 0);
  });

  test(`should move to next image (${mode})`, async ({ page }) => {
    await page.getByRole('button', { name: 'Next Image' }).click();
    await checkForCanvasSnapshot(page, '', paths.nextImage, 0);
  });

  test(`should flip horizontally (${mode})`, async ({ page }) => {
    await page.getByRole('button', { name: 'Flip H' }).click();
    await checkForCanvasSnapshot(page, '', paths.flipH, 0);
  });

  test(`should rotate absolute 150 (${mode})`, async ({ page }) => {
    const readCenter = () =>
      page.evaluate(() => {
        const viewport = window.cornerstone
          .getRenderingEngine('myRenderingEngine')
          .getViewport<PlanarViewport>('CT_STACK_GENERIC');
        const { clientWidth, clientHeight } = viewport.element;
        return {
          rotation: viewport.getViewState().rotation,
          world: viewport.canvasToWorld([clientWidth / 2, clientHeight / 2]),
        };
      });
    const before = await readCenter();
    await page.getByRole('button', { name: 'Rotate Absolute 150' }).click();
    const after = await readCenter();
    expect(after.rotation).toBe(150);
    after.world.forEach((value, axis) => {
      expect(value).toBeCloseTo(before.world[axis], 5);
    });
    await checkForCanvasSnapshot(page, '', paths.rotate, 0);
  });

  test(`should invert (${mode})`, async ({ page }) => {
    await page.getByRole('button', { name: 'Invert' }).click();
    await checkForCanvasSnapshot(page, '', paths.invert, 0);
  });

  test(`should reset after random transforms (${mode})`, async ({ page }) => {
    await page
      .getByRole('button', { name: 'Apply Random Zoom And Pan' })
      .click();
    await page.getByRole('button', { name: 'Rotate Random' }).click();
    await page.getByRole('button', { name: 'Reset Viewport' }).click();
    await checkForCanvasSnapshot(page, '', paths.reset, 0);
  });
}

test.describe('Stack API Next (GPU)', () => {
  test.beforeEach(navigateToExample());

  test('should use PlanarViewport GPU runtime', async ({ page }) => {
    await expectViewportRuntime(page, [
      {
        renderingEngineId: 'myRenderingEngine',
        viewportId: 'CT_STACK_GENERIC',
        constructorName: 'PlanarViewport',
        type: 'planar',
        renderModesByDisplaySetId: {
          'stack-api-next:primary': 'vtkFrame',
        },
      },
    ]);
  });

  createStackAPITests('GPU', {
    setVoi: screenShotPaths.stackAPINext.setVoi,
    nextImage: screenShotPaths.stackAPINext.nextImage,
    flipH: screenShotPaths.stackAPINext.flipH,
    rotate: screenShotPaths.stackAPINext.rotate,
    invert: screenShotPaths.stackAPINext.invert,
    reset: screenShotPaths.stackAPINext.reset,
  });
});

test.describe('Stack API Next (CPU readiness)', () => {
  test('should keep toolbar disabled until the stack is ready (CPU)', async ({
    page,
  }) => {
    await navigateToExample(
      { cpu: 'true', stackReadyDelayMs: '1000' },
      { settleMs: 0, waitForCanvas: false }
    )({ page });

    const nextImageButton = page.getByRole('button', { name: 'Next Image' });

    await expect(nextImageButton).toBeDisabled();
    await expect(nextImageButton).toBeEnabled({ timeout: 15000 });
    await nextImageButton.click();

    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const engine =
            window.cornerstone?.getRenderingEngine?.('myRenderingEngine');
          const viewport =
            engine?.getViewport<PlanarViewport>('CT_STACK_GENERIC');

          return viewport?.getCurrentImageIdIndex?.() ?? -1;
        });
      })
      .toBe(1);
  });
});

test.describe('Stack API Next (CPU)', () => {
  test.beforeEach(navigateToExample({ cpu: 'true' }));

  test('should use PlanarViewport CPU runtime', async ({ page }) => {
    await expectViewportRuntime(page, [
      {
        renderingEngineId: 'myRenderingEngine',
        viewportId: 'CT_STACK_GENERIC',
        constructorName: 'PlanarViewport',
        type: 'planar',
        renderModesByDisplaySetId: {
          'stack-api-next:primary': 'canvasFrame',
        },
      },
    ]);
  });

  test('should visually update after one next-image click (CPU)', async ({
    page,
  }) => {
    const before = await readViewportPixels(page);
    expect(countContentPixels(before)).toBeGreaterThan(0);

    await page.getByRole('button', { name: 'Next Image' }).click();

    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const engine =
            window.cornerstone?.getRenderingEngine?.('myRenderingEngine');
          const viewport =
            engine?.getViewport<PlanarViewport>('CT_STACK_GENERIC');

          return viewport?.getCurrentImageIdIndex?.() ?? -1;
        });
      })
      .toBe(1);

    // The image index can change before WebKit composites the next frame.
    // Compare the settled canvas at its native size, including on phones.
    await expect
      .poll(async () => {
        const after = await readViewportPixels(page);
        const diff = compareViewportPixels(before, after);
        return (
          diff.sameSize &&
          countContentPixels(after) > 0 &&
          diff.differingPixels > 0
        );
      })
      .toBe(true);
  });

  createStackAPITests('CPU', {
    setVoi: screenShotPaths.stackAPINext.cpuSetVoi,
    nextImage: screenShotPaths.stackAPINext.cpuNextImage,
    flipH: screenShotPaths.stackAPINext.cpuFlipH,
    rotate: screenShotPaths.stackAPINext.cpuRotate,
    invert: screenShotPaths.stackAPINext.cpuInvert,
    reset: screenShotPaths.stackAPINext.cpuReset,
  });
});
