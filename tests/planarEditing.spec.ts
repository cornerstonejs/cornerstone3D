import { wheelOverCanvas } from './utils/wheelOverCanvas';
import { expect, test, type Page } from '@playwright/test';
import type { PlanarViewport } from '@cornerstonejs/core';
import { getVisibleViewportCanvas, visitExample } from './utils';
import {
  countPixelsDifferingBy,
  readViewportPixels,
} from './utils/viewportPixels';

async function draw(page: Page, pane: number, y: number) {
  const canvas = getVisibleViewportCanvas(page, pane);
  await canvas.scrollIntoViewIfNeeded();
  const bounds = await canvas.boundingBox();
  // The example lays out two 512 px panes side by side. A phone narrows
  // each pane to about 242 px, so fixed coordinates cross into its peer.
  const scaleX = bounds.width / 512;
  const scaleY = bounds.height / 512;
  await page.mouse.move(bounds.x + 220 * scaleX, bounds.y + y * scaleY);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 295 * scaleX, bounds.y + (y + 40) * scaleY, {
    steps: 6,
  });
  await page.mouse.up();
  await page.mouse.move(20, 20);
}

test('shares measurements on the same slice with independent viewport styles', async ({
  page,
}) => {
  await visitExample(page, 'sharedToolState');
  const panes = page.locator('[data-viewport-uid]');
  await expect(panes).toHaveCount(2);
  const lines = (i: number) => panes.nth(i).locator('svg line');
  await draw(page, 0, 205);
  await expect(lines(1).first()).toHaveAttribute('stroke', 'cyan');
  await expect(lines(0).first()).not.toHaveAttribute('stroke', 'cyan');
  const first = await lines(0).count();
  await draw(page, 1, 315);
  await expect.poll(() => lines(0).count()).toBeGreaterThan(first);
  const left = await lines(0).count();
  await expect(lines(1)).toHaveCount(left);
  await getVisibleViewportCanvas(page, 0).hover();
  await wheelOverCanvas(getVisibleViewportCanvas(page, 0), 180);
  await expect(lines(0)).toHaveCount(0);
  await expect(lines(1)).toHaveCount(left);
  await wheelOverCanvas(getVisibleViewportCanvas(page, 0), -180);
  await expect(lines(0)).toHaveCount(left);
});

test('returns to both lengths on the same image after opening a cached reconstruction', async ({
  page,
}) => {
  await visitExample(page, 'acquisitionToReformatWithAnnotations');
  const show = page.getByRole('button', { name: 'Show axial reconstruction' });
  const back = page.getByRole('button', { name: 'Show original images' });
  await expect(show).toBeEnabled();
  const pane = await page.evaluateHandle(() =>
    window.cornerstone
      .getRenderingEngines()[0]
      .getViewport<PlanarViewport>('CT_VIEWPORT')
  );
  const slice = () => pane.evaluate((p) => p.getCurrentImageIdIndex());
  const lines = page.locator('[data-viewport-uid] svg line');
  await draw(page, 0, 205);
  await expect(lines.first()).toBeVisible();
  const first = await lines.count();
  await show.click();
  await expect(back).toBeEnabled();
  expect(await slice()).toBe(80);
  await expect(lines).toHaveCount(first);
  await draw(page, 0, 315);
  await expect.poll(() => lines.count()).toBeGreaterThan(first);
  const both = await lines.count();
  await back.click();
  await expect(show).toBeEnabled();
  expect(await slice()).toBe(80);
  expect(
    await pane.evaluate(
      (p) => p === window.cornerstone.getRenderingEngines()[0].getViewport(p.id)
    )
  ).toBe(true);
  await expect(lines).toHaveCount(both);
});

test('circle and sphere edits share one target and undo history across planes', async ({
  page,
}) => {
  await visitExample(page, 'acquisitionToReformatWithSegmentations');
  const plane = page.locator('#plane');
  const brush = page.locator('#brush');
  await expect(brush).toHaveValue('Circle');
  const filledSlices = () =>
    page.evaluate(() => {
      const { cornerstone: core, cornerstoneTools: tools } =
        window as Window & {
          cornerstoneTools: typeof import('@cornerstonejs/tools');
          cornerstone: typeof import('@cornerstonejs/core');
        };
      const view = core.getRenderingEngines()[0].getViewport('CT_VIEWPORT');
      const id = tools.context.forViewport(view).activeSegmentationId;
      if (!id) throw new Error('Lost the editing target');
      const mask =
        tools.segmentation.state.getSegmentation(id).representationData
          .Labelmap;
      return mask.imageIds.filter((imageId) =>
        core.cache
          .getImage(imageId)
          .getPixelData()
          .some((value) => value !== 0)
      ).length;
    });
  await draw(page, 0, 205);
  await expect.poll(filledSlices).toBe(1);
  await plane.selectOption('axial');
  await expect(brush).toHaveValue('Circle');
  await brush.selectOption('Sphere');
  await draw(page, 0, 315);
  await expect.poll(filledSlices).toBeGreaterThan(1);
  const firstSphere = await filledSlices();
  await plane.selectOption('sagittal');
  await page.waitForFunction(() => {
    const core = window.cornerstone;
    const view = core
      .getRenderingEngines()[0]
      .getViewport<PlanarViewport>('CT_VIEWPORT');
    return (
      view.getVolumeId() &&
      core.cache.getVolume(view.getVolumeId())?.loadStatus.loaded
    );
  });
  await expect(brush).toHaveValue('Sphere');
  await draw(page, 0, 230);
  await expect.poll(filledSlices).toBeGreaterThan(firstSphere);
  const both = await filledSlices();
  await plane.selectOption('coronal');
  await plane.selectOption('acquisition');
  for (const count of [firstSphere, 1, 0]) {
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(filledSlices).toBe(count);
  }
  for (const count of [1, firstSphere, both]) {
    await page.getByRole('button', { name: 'Redo' }).click();
    await expect.poll(filledSlices).toBe(count);
  }
});

test('a mask remains visible over PET regardless of which layer is added first', async ({
  page,
}) => {
  await visitExample(page, 'acquisitionFusion');
  const pane = await page.evaluateHandle(() =>
    window.cornerstone
      .getRenderingEngines()[0]
      .getViewport<PlanarViewport>('CT_ACQUISITION')
  );
  const framing = () =>
    pane.evaluate((p) => ({
      slice: p.getCurrentImageId(),
      framing: window.cornerstone.viewportProjection.getFraming(p),
    }));
  const initial = await framing();
  const ct = await readViewportPixels(page);
  const addPet = page.getByRole('button', { name: 'Add PET' });
  const removePet = page.getByRole('button', { name: 'Remove PET' });
  const add = async () => {
    await addPet.click();
    await expect(removePet).toBeEnabled();
    await page.waitForFunction(
      () => {
        const core = window.cornerstone;
        const view = core
          .getRenderingEngines()[0]
          .getViewport<PlanarViewport>('CT_ACQUISITION');
        const pet = view
          .getVolumeIds()
          .find((id) => view.getDisplaySetIdForVolumeId(id) === 'PET');
        return pet && core.cache.getVolume(pet)?.loadStatus.loaded;
      },
      undefined,
      { timeout: 30000 }
    );
    expect(await framing()).toEqual(initial);
  };
  await add();
  const fused = await readViewportPixels(page);
  expect(countPixelsDifferingBy(ct, fused, 5)).toBeGreaterThan(10000);
  await page.getByRole('button', { name: 'Create editable labelmap' }).click();
  await expect(
    page.getByRole('button', { name: 'Editing CT labelmap' })
  ).toBeVisible();
  await draw(page, 0, 205);
  const painted = await readViewportPixels(page);
  expect(countPixelsDifferingBy(fused, painted, 5)).toBeGreaterThan(1000);
  await removePet.click();
  await expect(addPet).toBeEnabled();
  expect(
    countPixelsDifferingBy(ct, await readViewportPixels(page), 5)
  ).toBeGreaterThan(1000);
  await add();
  const restored = await readViewportPixels(page);
  expect(countPixelsDifferingBy(painted, restored, 5)).toBe(0);
});

test('the unmarked CT stays in sync with the editable viewport', async ({
  page,
}) => {
  await visitExample(page, 'acquisitionViewportsWithSegmentationSync');
  const right = await readViewportPixels(page, 1);
  await draw(page, 0, 205);
  const painted = await readViewportPixels(page);
  expect(countPixelsDifferingBy(right, painted, 5)).toBeGreaterThan(1000);
  expect(
    countPixelsDifferingBy(right, await readViewportPixels(page, 1), 0)
  ).toBe(0);
  const slices = () =>
    page.evaluate(() =>
      window.cornerstone
        .getRenderingEngines()[0]
        .getViewports()
        .map((view) => {
          if (!(view instanceof window.cornerstone.PlanarViewport)) {
            throw new Error('Expected a planar viewport');
          }
          return view.getCurrentImageIdIndex();
        })
    );
  await getVisibleViewportCanvas(page, 0).hover();
  await wheelOverCanvas(getVisibleViewportCanvas(page, 0), 180);
  await expect.poll(slices).toEqual([1, 1]);
  await getVisibleViewportCanvas(page, 1).hover();
  await wheelOverCanvas(getVisibleViewportCanvas(page, 1), -180);
  await expect.poll(slices).toEqual([0, 0]);
  // Compositing a remounted, translucent WebGL mask can round a channel
  // by one level. The unmarked CT must be byte-identical.
  expect(
    countPixelsDifferingBy(painted, await readViewportPixels(page), 1)
  ).toBe(0);
  expect(
    countPixelsDifferingBy(right, await readViewportPixels(page, 1), 0)
  ).toBe(0);
});
