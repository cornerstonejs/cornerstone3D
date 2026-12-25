import { expect, test, type Page } from '@playwright/test';
import { createExampleUrl } from './utils/createExampleUrl';

const LUNGS = 0;
const BONES = 1;
const NODULE = 2;

/** The stored volumes in ml, once the table has measured all rows. */
async function volumes(page: Page) {
  const cells = page.locator('#content output');
  await expect(async () => {
    const texts = await cells.allTextContents();
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.every(Boolean)).toBe(true);
  }).toPass({ timeout: 30000 });
  return (await cells.allTextContents()).map(parseFloat);
}

/** Statistics read every voxel, which takes a busy machine a while. */
const settled = (page: Page) =>
  expect.poll(() => volumes(page), { timeout: 30000 });

const press = (page: Page, name: string) =>
  page
    .locator('#demo-toolbar')
    .getByRole('button', { name, exact: true })
    .click();

/** Runs an action and waits for its answer in the status line. */
async function edit(page: Page, name: string, answer = 'done') {
  await press(page, name);
  await expect(page.locator('#status')).toHaveText(`${name}: ${answer}`, {
    timeout: 60000,
  });
}

test.beforeEach(async ({ page }) => {
  page.on('pageerror', (error) =>
    expect.soft(error, error.message).toBeUndefined()
  );
  await page.goto(createExampleUrl('editSegments.html').href);
  await expect(page.locator('#status')).toHaveText('Ready', { timeout: 90000 });
  expect(await volumes(page)).toEqual([0, 0, 0]);
});

test('a prediction of two organs is one proposal, one decision and two steps', async ({
  page,
}) => {
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  const accept = page.getByRole('button', { name: 'Accept', exact: true });
  await expect(undo).toBeDisabled();
  await edit(page, 'Find lungs and bones');
  // A preview is not stored.
  expect(await volumes(page)).toEqual([0, 0, 0]);
  await accept.click();
  await expect
    .poll(async () => (await volumes(page))[LUNGS], { timeout: 30000 })
    .toBeGreaterThan(0);
  const stored = await volumes(page);
  // The lungs of an adult, without the hollow table.
  expect(stored[LUNGS]).toBeGreaterThan(3000);
  expect(stored[LUNGS]).toBeLessThan(8000);
  expect(stored[BONES]).toBeGreaterThan(500);
  expect(stored[NODULE]).toBe(0);

  await expect(accept).toBeDisabled();
  await undo.click();
  await expect(accept).toBeEnabled();
  expect(await volumes(page)).toEqual([0, 0, 0]);
  await undo.click();
  await expect(accept).toBeDisabled();
  await expect(undo).toBeDisabled();
  await press(page, 'Redo');
  await press(page, 'Redo');
  await settled(page).toEqual(stored);

  // The nodule takes its voxels from the lungs and the bones, or shares them.
  await edit(page, 'Apply ball');
  const [lungs, bones, nodule] = await volumes(page);
  expect(nodule).toBeGreaterThan(10);
  expect(lungs + bones).toBeLessThan(stored[LUNGS] + stored[BONES]);
  await undo.click();
  await settled(page).toEqual(stored);
  await page.selectOption('#overlap', 'none');
  await edit(page, 'Apply ball');
  await settled(page).toEqual([stored[LUNGS], stored[BONES], nodule]);
});

test('set, remove, one slice and growth change the selected segment only', async ({
  page,
}) => {
  await edit(page, 'Apply ball');
  const [, , ball] = await volumes(page);
  await edit(page, 'Grow');
  const [, , grown] = await volumes(page);
  expect(grown).toBeGreaterThan(ball);
  await page.selectOption('#operation', 'set');
  await edit(page, 'Apply ball');
  await expect
    .poll(async () => (await volumes(page))[NODULE], { timeout: 30000 })
    .toBe(ball);
  await edit(page, 'Clear slice');
  const [, , cut] = await volumes(page);
  expect(cut).toBeGreaterThan(0);
  expect(cut).toBeLessThan(ball);
  await page.selectOption('#operation', 'remove');
  await edit(page, 'Apply ball');
  await expect
    .poll(async () => (await volumes(page))[NODULE], { timeout: 30000 })
    .toBe(0);
});

test('cancel stops the model, a lock and a newer stroke refuse an edit', async ({
  page,
}) => {
  await press(page, 'Find lungs and bones');
  await press(page, 'Cancel');
  const status = page.locator('#status');
  await expect(status).toHaveText('Find lungs and bones: nothing changed');
  await expect(
    page.getByRole('button', { name: 'Undo', exact: true })
  ).toBeDisabled();

  // A stroke while the model runs is newer than its input.
  await press(page, 'Find lungs and bones');
  const canvas = page.locator('#content canvas.cornerstone-canvas').first();
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + 200, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + 230, box.y + 210);
  await page.mouse.up();
  await expect(status).toHaveText(
    'Find lungs and bones: refused, the mask changed while the model was running',
    { timeout: 30000 }
  );
  const [, , stroke] = await volumes(page);
  expect(stroke).toBeGreaterThan(0);

  const row = page.locator('#content tr').nth(NODULE);
  await row.getByRole('button', { name: 'Lock', exact: true }).click();
  await edit(page, 'Apply ball', 'refused, the segment is locked');
  expect((await volumes(page))[NODULE]).toBe(stroke);
});

test('names, colors and rows are steps on the same list', async ({ page }) => {
  await edit(page, 'Apply ball');
  const [, , ball] = await volumes(page);
  const rows = page.locator('#content tr');
  const label = rows.nth(NODULE).locator('input[type=text]');
  await label.fill('Lesion');
  await label.blur();
  await rows
    .nth(NODULE)
    .getByRole('button', { name: 'Delete', exact: true })
    .click();
  await expect(rows).toHaveCount(2);
  await press(page, 'Undo');
  await expect(rows).toHaveCount(3);
  await expect(label).toHaveValue('Lesion');
  await expect
    .poll(async () => (await volumes(page))[NODULE], { timeout: 30000 })
    .toBe(ball);
  await press(page, 'Undo');
  await expect(label).toHaveValue('Nodule');
  await press(page, 'Undo');
  await expect
    .poll(async () => (await volumes(page))[NODULE], { timeout: 30000 })
    .toBe(0);
});
