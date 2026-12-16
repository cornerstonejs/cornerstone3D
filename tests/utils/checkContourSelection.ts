import { expect, type Page } from '@playwright/test';
import { checkForCanvasSnapshot } from './index';

export async function checkContourSelection(
  page: Page,
  selectedSnapshot: string
) {
  const checkbox = page.getByRole('checkbox', { name: 'Select segmentation' });
  const canvas = 'canvas.cornerstone-canvas';
  await expect(checkbox).not.toBeChecked();
  await checkForCanvasSnapshot(page, canvas, 'inactive.png');
  await checkbox.check();
  await checkForCanvasSnapshot(page, canvas, selectedSnapshot);
  await checkbox.uncheck();
  await checkForCanvasSnapshot(page, canvas, 'inactive.png');
}
