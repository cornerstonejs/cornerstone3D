import { wheelOverCanvas } from './utils/wheelOverCanvas';
import { expect, test } from '@playwright/test';
import type { PlanarViewport } from '@cornerstonejs/core';
import {
  checkForCanvasSnapshot,
  createExampleUrl,
  getVisibleViewportCanvas,
} from './utils';
import { isCompatibilityMode } from './utils/compatibilityMode';

for (const tiled of [false, true]) {
  for (const plane of ['image', 'sagittal']) {
    test(`basic planar ${plane} with ${tiled ? 'tiled' : 'context pool'} rendering`, async ({
      page,
    }) => {
      const url = createExampleUrl('basicPlanar.html');
      if (isCompatibilityMode()) url.searchParams.set('cpu', '1');
      if (tiled)
        await page.addInitScript(() => {
          window.IS_TILED = true;
        });
      if (plane === 'sagittal') url.searchParams.set('plane', 'sagittal');
      await page.goto(url.href);
      await expect(page.locator('output')).toHaveText(
        plane === 'image' ? 'Slice 1 of 1' : 'Slice 257 of 512',
        { timeout: 30000 }
      );
      if (tiled) {
        expect(
          await page.evaluate(
            () =>
              window.cornerstone.getRenderingEngines()[0] instanceof
              window.cornerstone.TiledRenderingEngine
          )
        ).toBe(true);
      }
      if (plane === 'sagittal') {
        await page.waitForFunction(() => {
          const core = window.cornerstone;
          const view = core
            .getRenderingEngines()[0]
            .getViewport<PlanarViewport>('CT');
          const volumeId = view.getVolumeId();
          return volumeId && core.cache.getVolume(volumeId)?.loadStatus.loaded;
        });
      }
      await checkForCanvasSnapshot(
        page,
        '.cornerstone-canvas',
        `${plane}${tiled ? '-tiled' : ''}.png`
      );
    });
  }
}

test('switches planes in place and returns to the selected source image', async ({
  page,
}) => {
  const url = createExampleUrl('basicPlanar.html');
  if (isCompatibilityMode()) url.searchParams.set('cpu', '1');
  await page.goto(url.href);
  await expect(page.locator('output')).toHaveText('Slice 1 of 1', {
    timeout: 30000,
  });
  const original = await page.evaluateHandle(() =>
    window.cornerstone
      .getRenderingEngines()[0]
      .getViewport<PlanarViewport>('CT')
  );
  await page.getByRole('button', { name: 'Load full series' }).click();
  await expect(page.locator('output')).toHaveText('Slice 1 of 135');
  await getVisibleViewportCanvas(page).hover();
  await wheelOverCanvas(getVisibleViewportCanvas(page), 180);
  await expect(page.locator('output')).toHaveText('Slice 2 of 135');
  const image = await original.evaluate(async (pane) => {
    await pane.setImageIdIndex(43);
    return pane.getCurrentImageId();
  });
  expect(image).toBeTruthy();
  for (const plane of ['sagittal', 'coronal', 'acquisition']) {
    await page.locator('#plane').selectOption(plane);
    await page.waitForFunction(
      ({ original, plane }) => {
        const core = window.cornerstone;
        const view = core
          .getRenderingEngines()[0]
          .getViewport<PlanarViewport>('CT');
        const normal = view.getResolvedView()?.toICamera()?.viewPlaneNormal;
        const axis = plane === 'sagittal' ? 0 : plane === 'coronal' ? 1 : 2;
        return view === original && normal && Math.abs(normal[axis]) > 0.99;
      },
      { original, plane }
    );
  }
  await expect
    .poll(() => original.evaluate((pane) => pane.getCurrentImageId()))
    .toBe(image);
});
