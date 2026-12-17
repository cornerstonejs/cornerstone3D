import { expect, test } from '@playwright/test';
import type { PlanarViewport } from '@cornerstonejs/core';
import { readViewportPixels } from '../utils/viewportPixels';
import {
  createExampleUrl,
  checkForCanvasSnapshot,
  expectViewportRuntime,
  getPlainVolumeSliceRenderMode,
  screenShotPaths,
} from '../utils/index';

const EXAMPLE = 'genericMultiVolumeAPI';
const SETTLE_MS = 8000;

function navigateToExample(params?: Record<string, string>) {
  return async ({ page }) => {
    const url = createExampleUrl(EXAMPLE + '.html');

    if (params) {
      for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(key, value);
      }
    }

    await page.goto(url.toString());
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('div#content');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(SETTLE_MS);
  };
}

function createMultiVolumeTests(mode: string, screenshotPath: string) {
  test(`keeps the PET palette and CT framing when toggling PET (${mode})`, async ({
    page,
  }) => {
    const toggle = page.getByRole('button', { name: 'Toggle PET' });
    const readout = page.locator('#event-details');
    const setValue = (id: string, value: number) =>
      page.locator('#' + id).evaluate((input: HTMLInputElement, value) => {
        input.value = String(value);
        input.dispatchEvent(new Event('input'));
      }, value);
    const colors = async () => {
      const { data } = await readViewportPixels(page);
      let count = 0;
      // Green padding and grayscale CT both have R == B.
      for (let i = 0; i < data.length; i += 4)
        if (Math.abs(data[i] - data[i + 2]) > 8) count++;
      return count;
    };
    const framing = () =>
      page.evaluate(() => {
        const view = window.cornerstone
          .getRenderingEngine('myRenderingEngine')
          .getViewport<PlanarViewport>('CT_SAGITTAL_STACK_GENERIC');
        return {
          state: view.getViewState(),
          ct: view.getDisplaySetAppearance('multi-volume-api-next:ct'),
          ids: view.getDisplaySets().map(({ displaySetId }) => displaySetId),
        };
      });
    await page.getByRole('button', { name: 'Set CT VOI Range' }).click();
    await page.evaluate(async () => {
      const view = window.cornerstone
        .getRenderingEngine('myRenderingEngine')
        .getViewport<PlanarViewport>('CT_SAGITTAL_STACK_GENERIC');
      await view.scroll(2);
      view.setViewState({ scale: [1.2, 1.2], anchorCanvas: [0.53, 0.49] });
    });
    await page.locator('#pet-palette').selectOption('heated_object');
    await setValue('pet-opacity', 0.7);
    await setValue('pet-threshold', 1.2);
    const before = await framing();
    const colored = await colors();
    expect(colored).toBeGreaterThan(100);
    for (let i = 0; i < 2; i++) {
      await toggle.click();
      await expect(readout).toContainText('hidden');
      expect(await colors()).toBe(0);
      await toggle.click();
      await expect(readout).toContainText(
        'shown · heated_object · Opacity 0.70 · Threshold 1.20'
      );
      expect(await colors()).toBe(colored);
      expect(await framing()).toEqual(before);
    }
    await setValue('pet-opacity', 0);
    await toggle.click();
    await toggle.click();
    await expect(page.locator('#pet-opacity')).toHaveValue('0');
    expect(await colors()).toBe(0);
    await setValue('pet-opacity', 0.5);
    await setValue('pet-threshold', 0);
    await expect(readout).toContainText(
      'heated_object · Opacity 0.50 · Threshold off'
    );
    expect(await colors()).toBeGreaterThan(100);
    await page.locator('#plane').selectOption('oblique');
    const orientation = (await framing()).state.orientation;
    expect(orientation).toMatchObject({
      viewPlaneNormal: [
        expect.closeTo(-0.596),
        expect.closeTo(0.545),
        expect.closeTo(-0.589),
      ],
    });
    await page.getByRole('button', { name: 'Reset Camera' }).click();
    await expect(page.locator('#plane')).toHaveValue('sagittal');
    await expect(page.locator('#pet-palette')).toHaveValue('heated_object');
    await page.getByRole('button', { name: 'Reset Viewport' }).click();
    await expect(page.locator('#pet-palette')).toHaveValue('hsv');
    await expect(page.locator('#pet-opacity')).toHaveValue('0.4');
  });

  test(`should render fused multi-volume data (${mode})`, async ({ page }) => {
    await checkForCanvasSnapshot(page, '', screenshotPath, 0);
  });
}

test.describe('Multi Volume API Next (GPU)', () => {
  test.beforeEach(navigateToExample());

  test('should use PlanarViewport GPU runtime', async ({ page }) => {
    await expectViewportRuntime(page, [
      {
        renderingEngineId: 'myRenderingEngine',
        viewportId: 'CT_SAGITTAL_STACK_GENERIC',
        constructorName: 'PlanarViewport',
        type: 'planar',
        renderModesByDisplaySetId: {
          'multi-volume-api-next:ct': getPlainVolumeSliceRenderMode(),
          'multi-volume-api-next:pt': getPlainVolumeSliceRenderMode(),
        },
      },
    ]);
  });

  createMultiVolumeTests('GPU', screenShotPaths.multiVolumeAPINext.viewport);
});

test.describe('Multi Volume API Next (CPU)', () => {
  test.beforeEach(navigateToExample({ cpu: 'true' }));

  test('should use PlanarViewport CPU runtime', async ({ page }) => {
    await expectViewportRuntime(page, [
      {
        renderingEngineId: 'myRenderingEngine',
        viewportId: 'CT_SAGITTAL_STACK_GENERIC',
        constructorName: 'PlanarViewport',
        type: 'planar',
        renderModesByDisplaySetId: {
          'multi-volume-api-next:ct': 'canvasCpuSlice',
          'multi-volume-api-next:pt': 'canvasCpuSlice',
        },
      },
    ]);
  });

  createMultiVolumeTests('CPU', screenShotPaths.multiVolumeAPINext.cpuViewport);
});
