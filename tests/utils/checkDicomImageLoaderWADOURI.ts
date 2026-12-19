import type { Page } from '@playwright/test';
import { test } from 'playwright-test-coverage';
import {
  checkForCanvasSnapshot,
  visitExample,
  screenShotPaths,
  waitForImageRendered,
  retryRemoteFixtures,
} from './index';
import { expectPlanarLayersDrawOnCpu } from './compatibilityMode';
import { dicomDimensions } from '../../packages/dicomImageLoader/examples/dicomImageLoaderWADOURI/dicomDimensions';

function getExpectedWadoImageId(imagePath: string) {
  if (imagePath.startsWith('TG_18')) {
    return `wadouri:https://raw.githubusercontent.com/OHIF/viewer-testdata/master/dcm/tg18/${imagePath.substring(6)}`;
  }

  return `wadouri:https://raw.githubusercontent.com/cornerstonejs/cornerstone3D/main/packages/dicomImageLoader/testImages/${imagePath}`;
}

async function ensureViewportFitsImage(page: Page, imagePath: string) {
  const dim = dicomDimensions[imagePath];
  if (!dim) {
    return;
  }

  const viewport = page.viewportSize();
  const needsWidth = dim.columns + 64;
  const needsHeight = dim.rows + 200;

  if (
    !viewport ||
    viewport.width < needsWidth ||
    viewport.height < needsHeight
  ) {
    await page.setViewportSize({
      width: Math.max(viewport?.width ?? 0, needsWidth),
      height: Math.max(viewport?.height ?? 0, needsHeight),
    });
  }
}

async function waitForCanvasSize(
  page: Page,
  expected: { columns: number; rows: number }
) {
  await page.waitForFunction(
    ({ width, height }) => {
      const canvas = document.querySelector(
        '#cornerstone-element canvas'
      ) as HTMLCanvasElement | null;
      return !!canvas && canvas.width === width && canvas.height === height;
    },
    { width: expected.columns, height: expected.rows },
    { timeout: 15000 }
  );
}

async function selectImageAndWaitForRender(page: Page, imagePath: string) {
  await ensureViewportFitsImage(page, imagePath);

  await waitForImageRendered(
    page,
    () => page.locator('#imageSelector').selectOption(imagePath),
    {
      expectedImageId: getExpectedWadoImageId(imagePath),
      // Larger budget than the 30s default: the large TG18 1k/2k images can
      // legitimately take a while to download+decode on the self-hosted
      // runner, and retryRemoteFixtures may add a few seconds of backoff on a
      // transient GitHub-raw failure.
      timeout: 60000,
    }
  );

  await expectPlanarLayersDrawOnCpu(page, 'dicomImageLoaderWADOURI');
  const dim = dicomDimensions[imagePath];
  if (dim) {
    await waitForCanvasSize(page, dim);
  }
}

// Both Playwright entry points exercise the same planar viewer. Keep the
// original test names and share the dcm2jpg reference images.
export function checkDicomImageLoaderWADOURI(generic: boolean) {
  test.beforeEach(async ({ page }) => {
    // Every image in this example is fetched over HTTP from
    // raw.githubusercontent.com, which intermittently rate-limits/drops requests
    // under the parallel workers on the self-hosted runner. Retry those fetches
    // with backoff so a single dropped response doesn't fail the image load.
    await retryRemoteFixtures(page);
    await visitExample(page, 'dicomImageLoaderWADOURI', {
      readySelector: '#imageSelector:enabled',
    });
  });

  test.afterEach(async ({ page }) => {
    if (page.isClosed()) {
      return;
    }

    await page.evaluate(() => {
      const cornerstone = (
        window as unknown as {
          cornerstone?: {
            getRenderingEngines?: () => Array<{ destroy?: () => void }>;
          };
        }
      ).cornerstone;

      cornerstone
        ?.getRenderingEngines?.()
        ?.forEach((renderingEngine) => renderingEngine.destroy?.());
    });
  });

  const prefix = generic ? '../../dicomImageLoaderWADOURI.spec.ts/' : '';
  for (const imagePath of Object.keys(dicomDimensions)) {
    const snapshotKey = imagePath
      .replace(/^CTImage\./, '')
      .replace(/\.dcm$/, '');
    const name =
      !generic && imagePath.startsWith('CTImage.')
        ? 'a dicom image with ' + imagePath.split('_')[1]
        : imagePath;
    test(`should load ${name}`, async ({ page }) => {
      await selectImageAndWaitForRender(page, imagePath);
      await checkForCanvasSnapshot(
        page,
        '.cornerstone-canvas',
        prefix + screenShotPaths.dicomImageLoaderWADOURI[snapshotKey]
      );
    });
  }
}
