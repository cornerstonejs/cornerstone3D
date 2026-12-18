import { wheelOverCanvas } from './utils/wheelOverCanvas';
import { expect, test, type Page } from '@playwright/test';
import type { PlanarViewport, VolumeViewport3D } from '@cornerstonejs/core';
import { createExampleUrl } from './utils/createExampleUrl';
import {
  expectPlanarLayersDrawOnCpu,
  isCompatibilityMode,
  validateCompatibilityRuntime,
} from './utils/compatibilityMode';

type ExampleWindow = typeof window & {
  cornerstone: typeof import('@cornerstonejs/core');
};

async function openExample(page: Page, name: string) {
  const url = createExampleUrl(name + '.html');
  if (isCompatibilityMode()) url.searchParams.set('cpu', '1');
  page.on('pageerror', (error) =>
    expect.soft(error, error.message).toBeUndefined()
  );
  await page.goto(url.href);
}

test.afterEach(async ({ page }, testInfo) => {
  await validateCompatibilityRuntime(page, testInfo.title);
  await expectPlanarLayersDrawOnCpu(page, testInfo.title);
});

test('scrolling either reformat links slices but keeps phase and zoom local', async ({
  page,
}) => {
  await openExample(page, 'linkedReformats');
  const captions = page.locator('#content p');
  const initial = ['Group 10 · Slice 33 of 64', 'Group 20 · Slice 33 of 64'];
  await expect(captions).toHaveText(initial);
  await page.getByRole('button', { name: 'Zoom right' }).click();
  const zoom = () =>
    page.evaluate(() => {
      const engine = (window as ExampleWindow).cornerstone.getRenderingEngine(
        'linked'
      );
      return ['phase-10', 'phase-20'].map((id) =>
        engine.getViewport<PlanarViewport>(id).getZoom()
      );
    });
  const before = await zoom();
  expect(before[0]).toBeCloseTo(1);
  expect(before[1]).toBeCloseTo(1.5);
  const canvases = page.locator('#content canvas.cornerstone-canvas');
  await canvases.nth(0).hover();
  await wheelOverCanvas(canvases.nth(0), 120);
  await expect(captions).not.toHaveText(initial);
  const left = await captions.first().textContent();
  await expect(captions.last()).toHaveText(
    left.replace('Group 10', 'Group 20')
  );
  await canvases.nth(1).hover();
  await wheelOverCanvas(canvases.nth(1), -120);
  await expect(captions).toHaveText(initial);
  expect(await zoom()).toEqual(before);
  await page.getByRole('combobox').selectOption({ label: 'Axial' });
  await expect(captions).toHaveText([/Group 10 .* of 48/, /Group 20 .* of 48/]);
});

test('resetting a tool and a representation inherits future application changes', async ({
  page,
}) => {
  await openExample(page, 'resetDefaultStyle');
  const captions = page.locator('#content p');
  await expect(captions.first()).toContainText(
    'Length 5 · Dash 2,5 · Angle 4 · Fill 90%'
  );
  for (const name of [
    'Reset left dash',
    'Reset left fill',
    'Change app defaults',
  ]) {
    await page.getByRole('button', { name }).click();
  }
  await expect(captions).toHaveText([
    'Left · Length 5 · Dash 16,6 · Angle 6 · Fill 65%',
    'Right · Length 2 · Dash 16,6 · Angle 6 · Fill 65%',
  ]);
  await page.getByRole('button', { name: 'Reset left Length' }).click();
  await expect(captions.first()).toContainText('Length 2');
  await page
    .getByRole('button', { name: 'Reset general annotation style' })
    .click();
  await expect(captions).toHaveText([
    'Left · Length 2 · Dash 16,6 · Angle 1 · Fill 65%',
    'Right · Length 2 · Dash 16,6 · Angle 1 · Fill 65%',
  ]);
  await page.getByRole('button', { name: 'Reset app Length' }).click();
  await expect(captions.first()).toContainText('Length 1');
  await expect(captions.last()).toContainText('Length 1');
});

test('an equal-endpoint threshold changes the mesh when reopened and undo restores its extent', async ({
  page,
}) => {
  await openExample(page, 'thresholdToSurface');
  const selected = page.locator('#content p').first();
  const full = 'Selected · 100, 101, 299, 300';
  const extent = () =>
    page.evaluate(() => {
      const core = (window as ExampleWindow).cornerstone;
      const view = core
        .getRenderingEngine('threshold')
        .getViewport<VolumeViewport3D>('surface');
      const mesh = view.getActors().find((entry) => entry.representationUID);
      if (
        !mesh ||
        !('getBounds' in mesh.actor) ||
        !core.cache.getGeometry(mesh.referencedId)
      )
        return 0;
      const [min, max] = mesh.actor.getBounds();
      return max - min;
    });
  const framing = () =>
    page.evaluate(() => {
      const view = (window as ExampleWindow).cornerstone
        .getRenderingEngine('threshold')
        .getViewport<VolumeViewport3D>('surface');
      const { parallelScale, focalPoint, position, viewUp } =
        view.getViewState();
      return { parallelScale, focalPoint, position, viewUp };
    });
  // A worker builds each mesh. On a busy runner the worker first spends
  // seconds loading its scripts.
  const meshTimeout = { timeout: 30000 };
  await expect(selected).toHaveText(full);
  await expect.poll(extent, meshTimeout).toBeGreaterThan(75);
  await page.getByRole('button', { name: 'Hide surface' }).click();
  await expect.poll(extent).toBe(0);
  await page.getByRole('button', { name: '100–100' }).click();
  await expect(selected).toHaveText('Selected · 100');
  await page.getByRole('button', { name: 'Show surface' }).click();
  await expect.poll(extent, meshTimeout).toBeGreaterThan(15);
  expect(await extent()).toBeLessThan(25);
  const before = await framing();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(selected).toHaveText(full);
  await expect.poll(extent, meshTimeout).toBeGreaterThan(75);
  expect(await framing()).toEqual(before);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(selected).toHaveText('Selected · 100');
  await expect.poll(extent, meshTimeout).toBeLessThan(25);
  await expect.poll(extent, meshTimeout).toBeGreaterThan(15);
  expect(await framing()).toEqual(before);
});
