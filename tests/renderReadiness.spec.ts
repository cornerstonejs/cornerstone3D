import { expect, test } from '@playwright/test';
import {
  setupRenderTracking,
  waitForViewportsRendered,
} from './utils/waitForViewportsRendered';

test('waits for the requested stack image and for a volume in the other pane', async ({
  page,
}) => {
  await setupRenderTracking(page);
  await page.evaluate(() => {
    const previous = { voxelManager: {} };
    const next = { voxelManager: {} };
    const calls = { image: 0, volume: 0 };
    const viewports = [
      {
        type: 'planar',
        viewportStatus: 'rendered',
        getCurrentMode: () => 'stack',
        getCurrentImageId: () => 'second',
        getImageData: () => {
          calls.image++;
          if (calls.image === 1) return;
          return calls.image === 2 ? previous : next;
        },
      },
      {
        type: 'planar',
        viewportStatus: 'rendered',
        getCurrentMode: () => 'volume',
        getVolumeIds: () => ['source'],
      },
    ];
    Object.assign(window, {
      calls,
      cornerstone: {
        getRenderingEngines: () => [{ getViewports: () => viewports }],
        cache: {
          getImage: (id: string) => id === 'second' && next,
          getVolume: (id: string) =>
            id === 'source' && { loadStatus: { loaded: ++calls.volume > 1 } },
        },
      },
    });
    for (const uid of ['left', 'right']) {
      const element = document.body.appendChild(document.createElement('div'));
      element.dataset.viewportUid = uid;
      element.dispatchEvent(new CustomEvent('CORNERSTONE_IMAGE_RENDERED'));
    }
  });
  await waitForViewportsRendered(page, 2, { quietMs: 0, timeout: 3000 });
  const calls = await page.evaluate(() => (window as any).calls);
  expect(calls.image).toBeGreaterThanOrEqual(3);
  expect(calls.volume).toBeGreaterThanOrEqual(2);
});
