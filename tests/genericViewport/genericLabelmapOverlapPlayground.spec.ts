import { expect, test, type Page } from '@playwright/test';
import {
  createExampleUrl,
  checkForCanvasSnapshot,
  expectViewportRuntime,
  getPlainVolumeSliceRenderMode,
  getVisibleViewportCanvas,
  screenShotPaths,
  simulateDrawPath,
} from '../utils/index';

type ToolsWindow = typeof window & {
  cornerstoneTools: typeof import('@cornerstonejs/tools');
};

const EXAMPLE = 'genericLabelmapOverlapPlayground';
const SETTLE_MS = 10000;
const TOOL_GROUP_ID = 'LABELMAP_OVERLAP_PLAYGROUND_TOOLGROUP';

function navigateToExample(params?: Record<string, string>) {
  return async ({ page }) => {
    const url = createExampleUrl(EXAMPLE + '.html');

    if (params) {
      for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(key, value);
      }
    }

    await page.goto(url.toString());
    await page.waitForLoadState('domcontentloaded');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(SETTLE_MS);
  };
}

async function paintOverlapOnSource(page) {
  const canvas = getVisibleViewportCanvas(page, 0);

  await simulateDrawPath(
    page,
    canvas,
    [
      [175, 160],
      [240, 165],
      [250, 245],
      [180, 255],
    ],
    {
      interpolateSteps: true,
    }
  );

  await page.waitForTimeout(1200);

  await page.getByRole('combobox').nth(1).selectOption('2');
  await page.getByRole('button', { name: 'Allow Overlap' }).click();

  await simulateDrawPath(
    page,
    canvas,
    [
      [205, 175],
      [285, 185],
      [280, 265],
      [205, 250],
    ],
    {
      interpolateSteps: true,
    }
  );

  await page.waitForTimeout(1500);
}

// Only the outline has the segment's full color. The fill is translucent.
function secondOutline(page: Page, viewportIndex: number) {
  return getVisibleViewportCanvas(page, viewportIndex).evaluate(
    (canvas: HTMLCanvasElement) => {
      const { cornerstoneTools } = window as ToolsWindow;
      const [r, g, b] = cornerstoneTools.display.defaultSegmentColor(2);
      const copy = document.createElement('canvas');
      copy.width = canvas.width;
      copy.height = canvas.height;
      const ctx = copy.getContext('2d');
      ctx.drawImage(canvas, 0, 0);
      const { data } = ctx.getImageData(0, 0, copy.width, copy.height);
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] === r && data[i + 1] === g && data[i + 2] === b) {
          count++;
        }
      }
      return count;
    }
  );
}

async function disableActivePrimaryTool(page: Page) {
  await page.evaluate((toolGroupId) => {
    const { ToolGroupManager } = (window as ToolsWindow).cornerstoneTools;
    const toolGroup = ToolGroupManager.getToolGroup(toolGroupId);
    const activeToolName = toolGroup.getActivePrimaryMouseButtonTool();

    if (activeToolName) {
      toolGroup.setToolDisabled(activeToolName);
    }
  }, TOOL_GROUP_ID);

  await page.waitForTimeout(300);
}

test.describe('Labelmap Overlap Playground - Next', () => {
  test.beforeEach(navigateToExample({ labelmapImageMapper: '1' }));

  test('should use PlanarViewport runtime', async ({ page }) => {
    await expectViewportRuntime(page, [
      {
        renderingEngineId: 'labelmapOverlapPlaygroundRenderingEngine',
        viewportId: 'OVERLAP_ACQUISITION',
        constructorName: 'PlanarViewport',
        type: 'planar',
        renderModesByDisplaySetId: {
          'labelmap-overlap-next:stack': 'vtkFrame',
        },
      },
      {
        renderingEngineId: 'labelmapOverlapPlaygroundRenderingEngine',
        viewportId: 'OVERLAP_AXIAL',
        constructorName: 'PlanarViewport',
        type: 'planar',
        renderModesByDisplaySetId: {
          'labelmap-overlap-next:volume': getPlainVolumeSliceRenderMode(),
        },
      },
      {
        renderingEngineId: 'labelmapOverlapPlaygroundRenderingEngine',
        viewportId: 'OVERLAP_SAGITTAL',
        constructorName: 'PlanarViewport',
        type: 'planar',
        renderModesByDisplaySetId: {
          'labelmap-overlap-next:volume': getPlainVolumeSliceRenderMode(),
        },
      },
      {
        renderingEngineId: 'labelmapOverlapPlaygroundRenderingEngine',
        viewportId: 'OVERLAP_CORONAL',
        constructorName: 'PlanarViewport',
        type: 'planar',
        renderModesByDisplaySetId: {
          'labelmap-overlap-next:volume': getPlainVolumeSliceRenderMode(),
        },
      },
    ]);
  });

  test('shows overlapping segments on the acquired images and the reformats', async ({
    page,
  }) => {
    await paintOverlapOnSource(page);
    await disableActivePrimaryTool(page);

    // The reference shows both layers at normal width. Move selection
    // to the empty segment and check that the active outline follows the
    // segment on both the acquisition plane and the axial reformat.
    const picker = page.getByRole('combobox').nth(1);
    const panes = [0, 1];
    const selected = await Promise.all(
      panes.map((i) => secondOutline(page, i))
    );
    await expect(picker).toHaveValue('2');
    await checkForCanvasSnapshot(
      page,
      '',
      screenShotPaths.labelmapOverlapNext.active,
      [0, 1, 2, 3]
    );
    await picker.selectOption('3');
    for (const i of panes) {
      await expect.poll(() => secondOutline(page, i)).toBeLessThan(selected[i]);
    }
    await checkForCanvasSnapshot(
      page,
      '',
      screenShotPaths.labelmapOverlapNext.viewport,
      [0, 1, 2, 3]
    );
    await picker.selectOption('2');
    for (const i of panes) {
      await expect.poll(() => secondOutline(page, i)).toBe(selected[i]);
    }
  });
});

test.describe('Labelmap Overlap Playground - Next (CPU)', () => {
  test.beforeEach(navigateToExample({ labelmapImageMapper: '1', cpu: 'true' }));

  test('should use PlanarViewport CPU runtime', async ({ page }) => {
    await expectViewportRuntime(page, [
      {
        renderingEngineId: 'labelmapOverlapPlaygroundRenderingEngine',
        viewportId: 'OVERLAP_ACQUISITION',
        constructorName: 'PlanarViewport',
        type: 'planar',
        renderModesByDisplaySetId: {
          'labelmap-overlap-next:stack': 'canvasFrame',
        },
      },
      {
        renderingEngineId: 'labelmapOverlapPlaygroundRenderingEngine',
        viewportId: 'OVERLAP_AXIAL',
        constructorName: 'PlanarViewport',
        type: 'planar',
        renderModesByDisplaySetId: {
          'labelmap-overlap-next:volume': 'canvasCpuSlice',
        },
      },
      {
        renderingEngineId: 'labelmapOverlapPlaygroundRenderingEngine',
        viewportId: 'OVERLAP_SAGITTAL',
        constructorName: 'PlanarViewport',
        type: 'planar',
        renderModesByDisplaySetId: {
          'labelmap-overlap-next:volume': 'canvasCpuSlice',
        },
      },
      {
        renderingEngineId: 'labelmapOverlapPlaygroundRenderingEngine',
        viewportId: 'OVERLAP_CORONAL',
        constructorName: 'PlanarViewport',
        type: 'planar',
        renderModesByDisplaySetId: {
          'labelmap-overlap-next:volume': 'canvasCpuSlice',
        },
      },
    ]);
  });
});
