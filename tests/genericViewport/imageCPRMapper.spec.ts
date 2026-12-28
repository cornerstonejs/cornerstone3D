import { expect, test } from '@playwright/test';
import { createExampleUrl, getVisibleViewportCanvas } from '../utils/index';
import {
  readViewportPixels,
  compareViewportPixels,
} from '../utils/viewportPixels';
import type { ViewportPixels } from '../utils/viewportPixels';

test('CPR Mapper reconstructs the same anatomy in both drawing directions', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const path = [
    [0.47, 0.18],
    [0.53, 0.37],
    [0.59, 0.58],
    [0.545, 0.77],
  ];
  let forward: ViewportPixels;
  for (const points of [path, [...path].reverse()]) {
    await page.goto(createExampleUrl('imageCPRMapper.html').href);
    await page.waitForFunction(
      () => {
        const core = (
          window as Window & {
            cornerstone?: typeof import('@cornerstonejs/core');
          }
        ).cornerstone;
        return core?.cache.getVolume(
          'cornerstoneStreamingImageVolume:CT_VOLUME_ID'
        )?.loadStatus.loaded;
      },
      undefined,
      { timeout: 60000 }
    );
    const source = getVisibleViewportCanvas(page);
    await source.scrollIntoViewIfNeeded();
    const box = await source.boundingBox();
    for (const [i, [x, y]] of points.entries()) {
      const position = { x: x * box.width, y: y * box.height };
      await source.hover({ position });
      await source.click({
        position,
        clickCount: i === points.length - 1 ? 2 : 1,
      });
    }
    await page.getByRole('button', { name: 'CPR Mapper' }).click();
    const pixels = await readViewportPixels(page, 1);
    // The empty background and any black padding have zero green.
    let anatomy = 0;
    for (let i = 1; i < pixels.data.length; i += 4)
      if (pixels.data[i] > 24) anatomy++;
    expect(errors).toEqual([]);
    expect(anatomy).toBeGreaterThan(pixels.width * pixels.height * 0.05);
    if (forward) {
      const diff = compareViewportPixels(forward, pixels);
      expect(diff.sameSize).toBe(true);
      // Allow a few rounding differences where the spline is resampled.
      expect(diff.differingPixels).toBeLessThan(
        pixels.width * pixels.height * 0.01
      );
    }
    forward = pixels;
  }
});
