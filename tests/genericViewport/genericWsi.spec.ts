import { expect, test } from '@playwright/test';
import type { Types, WSIViewport } from '@cornerstonejs/core';
import {
  createExampleUrl,
  expectViewportRuntime,
  screenShotPaths,
} from '../utils/index';

const EXAMPLE = 'genericWsi';
const SETTLE_MS = 5000;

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

test.describe('WSIViewport', () => {
  test.beforeEach(navigateToExample());

  test('should use WSIViewport runtime', async ({ page }) => {
    await expectViewportRuntime(page, [
      {
        renderingEngineId: 'myRenderingEngine',
        viewportId: 'wsiGenericViewport',
        constructorName: 'WSIViewport',
        type: 'wholeSlide',
        renderModesByDisplaySetId: {
          'wsi-next:primary': 'wsi2d',
        },
      },
    ]);
  });

  test('should render WSI data', async ({ page }) => {
    // WSIViewport renders through dicom-microscopy-viewer's tile DOM, not
    // through the main canvas, so checkForCanvasSnapshot captures only the
    // background color. Take an element screenshot of the viewport container
    // so the actual tiles end up in the baseline.
    const viewport = page.locator('[data-viewport-uid]').first();
    await viewport.waitFor({ state: 'visible' });
    const buffer = await viewport.screenshot();
    await expect(buffer).toMatchSnapshot(screenShotPaths.wsiNext.viewport, {
      threshold: 0.005,
      // The dicom-microscopy-viewer scale-bar overlay ("1000 µm") re-rasterizes
      // its glyphs slightly differently across CI environments, plus sub-pixel
      // tile-edge AA — together ~0.0014 of the frame (measured). The budget is
      // set to ~2x that to absorb run-to-run variation while staying tight
      // enough to catch a real overlay/tile regression, and lets the existing
      // baseline keep working without per-environment regeneration.
      maxDiffPixelRatio: 0.003,
    });
  });

  test('should report rendered once the map has drawn the tiles of its view', async ({
    page,
  }) => {
    const getStatus = () =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              cornerstone: typeof import('@cornerstonejs/core');
            }
          ).cornerstone
            .getRenderingEngine('myRenderingEngine')
            ?.getViewport('wsiGenericViewport')?.viewportStatus
      );

    await expect.poll(getStatus, { timeout: 20000 }).toBe('rendered');

    const imageRendered = page.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          const viewport = (
            window as unknown as {
              cornerstone: typeof import('@cornerstonejs/core');
            }
          ).cornerstone
            .getRenderingEngine('myRenderingEngine')
            .getViewport('wsiGenericViewport');

          viewport.element.addEventListener(
            'CORNERSTONE_IMAGE_RENDERED',
            () => resolve(true),
            { once: true }
          );
          viewport.setZoom(viewport.getZoom() * 2);
        })
    );

    expect(await imageRendered).toBe(true);
    await expect.poll(getStatus, { timeout: 20000 }).toBe('rendered');
  });

  test('should keep the zoom of the wheel through a pan', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'A phone has no wheel and no middle button');

    const viewport = page.locator('[data-viewport-uid]').first();
    const { x, y } = await viewport.boundingBox();
    /** The zoom against the fit, and where a point of the slide shows. */
    const read = (at: [number, number], tissue?: number[]) =>
      page.evaluate(
        ([at, tissue]) => {
          const viewport = (
            window as unknown as {
              cornerstone: typeof import('@cornerstonejs/core');
            }
          ).cornerstone
            .getRenderingEngine('myRenderingEngine')
            .getViewport('wsiGenericViewport') as WSIViewport;
          const point = tissue ?? Array.from(viewport.canvasToWorld(at));

          return {
            zoom: viewport.getViewFraming().zoom,
            tissue: point,
            shows: Array.from(viewport.worldToCanvas(point as Types.Point3)),
          };
        },
        [at, tissue] as const
      );
    const from: [number, number] = [330, 200];

    expect((await read(from)).zoom).toBeCloseTo(1, 6);
    await page.mouse.move(x + from[0], y + from[1]);

    // The microscopy viewer zooms on the wheel by itself, in some frames.
    let last = 0;

    for (let notch = 0; notch < 4; notch++) {
      await page.mouse.wheel(0, -240);
      await page.waitForTimeout(350);
    }
    await expect
      .poll(async () => {
        const { zoom } = await read(from);
        const isAtRest = zoom === last;

        last = zoom;

        return isAtRest && zoom > 2;
      })
      .toBe(true);

    const { zoom, tissue } = await read(from);

    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(x + from[0] - 90, y + from[1] + 60, { steps: 6 });
    await page.mouse.up({ button: 'middle' });

    const after = await read(from, tissue);

    expect(after.zoom).toBeCloseTo(zoom, 6);
    expect(Math.abs(after.shows[0] - (from[0] - 90))).toBeLessThan(2);
    expect(Math.abs(after.shows[1] - (from[1] + 60))).toBeLessThan(2);
  });
});
