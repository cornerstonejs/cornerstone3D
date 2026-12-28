import { expect, test, type Page } from '@playwright/test';
import { createExampleUrl } from './utils/createExampleUrl';

/** Draws a horizontal length across the middle of the left viewport. */
async function drawLength(page: Page, offsetY: number) {
  const canvas = page.locator('#left-viewport canvas').first();
  const box = await canvas.boundingBox();
  const x = box.x + box.width / 2 - 60;
  const y = box.y + box.height / 2 + offsetY;
  await page.mouse.move(x, y);
  await page.mouse.down();
  // Paced moves register on a loaded runner, where one jump can be dropped.
  await page.waitForTimeout(150);
  for (let step = 1; step <= 10; step++) {
    await page.mouse.move(x + step * 12, y);
    await page.waitForTimeout(30);
  }
  await page.mouse.up();
}

const lines = (page: Page, id: string) =>
  page.locator(`#${id}-viewport svg line`).count();

test('custom rules decide which lengths the right viewport shows', async ({
  page,
}) => {
  page.on('pageerror', (error) =>
    expect.soft(error, error.message).toBeUndefined()
  );
  await page.goto(createExampleUrl('customScopeRules.html').href);
  const status = page.locator('#right-status li');
  const rules = page.locator('#right-rules');
  const group = page.locator('#right-group');
  await expect(rules).toHaveText(
    'Right viewport rules: annotation {"displaySet":"same","dimensionGroup":"same"}, where {}'
  );

  await drawLength(page, -40);
  await page.selectOption('#reader', 'bob');
  await drawLength(page, 40);
  await expect(status).toHaveText([
    'Length by alice at group 10: not shown, dimensionGroup rule',
    'Length by bob at group 10: not shown, dimensionGroup rule',
  ]);
  const drawn = await lines(page, 'left');
  expect(drawn).toBeGreaterThan(0);
  expect(await lines(page, 'right')).toBe(0);

  await page.selectOption('#right-rule', 'window');
  await expect(status).toHaveText([
    'Length by alice at group 10: shown',
    'Length by bob at group 10: shown',
  ]);
  await expect.poll(() => lines(page, 'right')).toBe(drawn);

  await page.check('#only-alice');
  await expect(rules).toContainText('where {"reader":"alice"}');
  await expect(status).toHaveText([
    'Length by alice at group 10: shown',
    'Length by bob at group 10: not shown, reader rule',
  ]);
  await expect.poll(() => lines(page, 'right')).toBeLessThan(drawn);
  expect(await lines(page, 'right')).toBeGreaterThan(0);

  await group.fill('13');
  await expect(page.locator('#right-caption')).toHaveText(
    'Right viewport · group 13'
  );
  await expect(status).toHaveText([
    'Length by alice at group 10: not shown, groupWindow rule',
    'Length by bob at group 10: not shown, groupWindow rule',
  ]);

  await page.selectOption('#right-rule', 'phase');
  await expect(status).toHaveText([
    'Length by alice at group 10: shown',
    'Length by bob at group 10: not shown, reader rule',
  ]);
  await group.fill('5');
  await expect(status).toHaveText([
    'Length by alice at group 10: not shown, cardiacPhase rule',
    'Length by bob at group 10: not shown, cardiacPhase rule',
  ]);

  // Removing the rules returns the right viewport to the built-in rule.
  await page.click('#toggle-rules');
  await expect(page.locator('#toggle-rules')).toHaveText('Add the rules');
  await expect(rules).toHaveText(
    'Right viewport rules: annotation {"displaySet":"same","dimensionGroup":"same"}, where {}'
  );
  await expect(page.locator('#right-rule')).toBeDisabled();
  await expect(page.locator('#only-alice')).not.toBeChecked();
  await group.fill('10');
  await expect(status).toHaveText([
    'Length by alice at group 10: shown',
    'Length by bob at group 10: shown',
  ]);

  await page.click('#toggle-rules');
  await page.selectOption('#right-rule', 'window');
  await group.fill('12');
  await expect(status).toHaveText([
    'Length by alice at group 10: shown',
    'Length by bob at group 10: shown',
  ]);
});
