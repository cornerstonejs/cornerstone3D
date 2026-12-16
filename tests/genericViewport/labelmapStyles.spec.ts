import { expect, test } from '@playwright/test';
import { visitExample } from '../utils';
import {
  countPixelsDifferingBy,
  readViewportPixels,
} from '../utils/viewportPixels';

test('outlines can be hidden in just the left viewport', async ({ page }) => {
  await visitExample(page, 'labelmapViewportSpecificConfiguration');
  const toggle = page.getByRole('button', {
    name: 'toggle outline rendering for left viewport',
  });
  await expect(toggle).toBeEnabled();
  const before = await readViewportPixels(page);
  expect(
    countPixelsDifferingBy(before, await readViewportPixels(page, 1), 0)
  ).toBe(0);
  await toggle.click();
  expect(
    countPixelsDifferingBy(before, await readViewportPixels(page), 0)
  ).toBeGreaterThan(1000);
  expect(
    countPixelsDifferingBy(before, await readViewportPixels(page, 1), 0)
  ).toBe(0);
  await toggle.click();
  expect(
    countPixelsDifferingBy(before, await readViewportPixels(page), 0)
  ).toBe(0);
});

test('each opacity slider updates only its own segment', async ({ page }) => {
  await visitExample(page, 'labelmapSegmentSpecificConfiguration');
  const center = page.getByRole('slider', { name: 'fill alpha for Segment 1' });
  const ring = page.getByRole('slider', { name: 'fill alpha for Segment 2' });
  await expect(center).toHaveValue('90');
  await expect(ring).toHaveValue('90');
  const before = await readViewportPixels(page);
  const points = (frame: typeof before) =>
    [0, 92].map((delta) => {
      const offset =
        4 * ((frame.height / 2) * frame.width + frame.width / 2 + delta);
      return frame.data.subarray(offset, offset + 3).toString('hex');
    });
  const [red, green] = points(before);
  await center.fill('0');
  const [background, unchanged] = points(await readViewportPixels(page));
  expect(unchanged).toBe(green);
  expect(background).not.toBe(red);
  await ring.fill('0');
  const [first, second] = points(await readViewportPixels(page));
  expect(first).toBe(background);
  expect(second).not.toBe(green);
  await ring.fill('90');
  await center.fill('90');
  expect(
    countPixelsDifferingBy(before, await readViewportPixels(page), 0)
  ).toBe(0);
});

test('local segment colors reset independently to the shared colors', async ({
  page,
}) => {
  await visitExample(page, 'labelmapSegmentColorChange');
  const initial = await readViewportPixels(page, 1);
  const compare = async (index: number) =>
    countPixelsDifferingBy(initial, await readViewportPixels(page, index), 0);
  expect(await compare(0)).toBeGreaterThan(1000);
  await page.getByRole('button', { name: 'Reset left colors' }).click();
  expect(await compare(0)).toBe(0);
  const picker = page.getByLabel('Right segment 2');
  await picker.fill('#0099ff');
  expect(await compare(1)).toBeGreaterThan(1000);
  expect(await compare(0)).toBe(0);
  await page.getByRole('button', { name: 'Reset right colors' }).click();
  expect(await compare(1)).toBe(0);
});

test('restoring a contour segmentation respects the individual segment eyes', async ({
  page,
}) => {
  await visitExample(page, 'contourRenderingConfiguration');
  const first = page.getByRole('button', {
    name: 'Hide segment 1',
    exact: true,
  });
  const all = page.getByRole('button', { name: 'Hide All Segments' });
  const contours = page.locator(
    'svg path[stroke], svg polyline[stroke], svg polygon[stroke]'
  );
  await expect(contours).toHaveCount(4);
  await first.click();
  await expect(contours).toHaveCount(3);
  const remaining = () =>
    contours.evaluateAll((paths) =>
      paths.map((path) => path.getAttribute('stroke')).sort()
    );
  const colors = await remaining();
  await all.click();
  await expect(contours).toHaveCount(0);
  await all.click();
  await expect(contours).toHaveCount(3);
  expect(await remaining()).toEqual(colors);
  await first.click();
  await expect(contours).toHaveCount(4);
  await page.getByRole('slider', { name: 'Outline width' }).fill('6');
  await expect(page.locator('svg [stroke-width="6"]')).toHaveCount(4);
});
