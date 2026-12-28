import { expect, test } from '@playwright/test';
import { createExampleUrl } from '../utils';

test('3D rotation uses the selected quality policy and restores the still image on release', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 1120 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(createExampleUrl('volumeViewport3DAdvanced.html').href);
  await page.waitForFunction(
    () =>
      window.cornerstone?.cache.getVolume(
        'cornerstoneStreamingImageVolume:CT_VOLUME_ID'
      )?.loadStatus.loaded,
    undefined,
    { timeout: 75000 }
  );
  const quality = () =>
    page.evaluate(() =>
      window.cornerstone.getVolume3DTargetFpsSnapshot('CT_3D')
    );
  const slices = () =>
    page.evaluate(() =>
      window.cornerstone
        .getRenderingEngine('myRenderingEngine')
        .getViewports()
        .filter((v) => v.id !== 'CT_3D')
        .map((v) => v.getViewState())
    );
  const toggle = page.locator('#interactive-fidelity-enabled');
  const target = page.locator('#interactive-fidelity-fps');
  const readout = page.locator('#target-fps-overlay');
  const canvas = page.locator('[data-viewport-uid="CT_3D"]');
  await expect(readout).toContainText('idle');
  const original = await slices();
  expect(original).toHaveLength(3);
  const baseline = await quality();
  expect(baseline.sampleDistance).toBeGreaterThan(0);
  await page.selectOption('#sampling', '2');
  const still = await quality();
  expect(still.sampleDistance).toBeCloseTo(2 * baseline.sampleDistance, 4);

  for (const adaptive of [false, true]) {
    await toggle.setChecked(adaptive);
    if (adaptive) {
      await expect(target).toBeEnabled();
      await target.fill('55');
      await expect(readout).toContainText('Target 55 FPS');
    } else {
      await expect(target).toBeDisabled();
    }
    const box = await canvas.boundingBox();
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.45);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) {
      await page.mouse.move(
        box.x + box.width * (0.3 + 0.04 * i),
        box.y + box.height * 0.5
      );
      // WebKit can dispatch a whole synthetic drag before the next render.
      // The FPS controller skips the first frame of every interaction.
      if (adaptive) {
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => resolve())
            )
        );
      }
    }
    await expect(readout).toContainText('Current');
    const during = await quality();
    expect(during.interacting).toBe(true);
    if (adaptive) {
      expect(during.policy).toBe('targetFps');
      expect(during.targetFps).toBe(55);
      expect(during.dragFrames).toBeGreaterThan(0);
    } else {
      expect(during.policy).toBe('fixedSampleDistance');
      expect(during.sampleDistance).toBeCloseTo(2 * still.sampleDistance, 4);
    }
    await page.mouse.up();
    await expect(readout).toContainText('idle');
    const restored = await quality();
    expect(restored.interacting).toBe(false);
    expect(restored.scale).toBe(1);
    expect(restored.sampleDistance).toBeCloseTo(still.sampleDistance, 4);
    expect(await slices()).toEqual(original);
  }
  expect(errors).toEqual([]);
});
