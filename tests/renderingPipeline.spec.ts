import type { Page } from '@playwright/test';
import { expect, test } from 'playwright-test-coverage';
import {
  checkForCanvasSnapshot,
  getVisibleViewportCanvas,
  isCompatibilityMode,
  screenShotPaths,
  simulateDrag,
  visitExample,
  waitForViewportsRendered,
} from './utils/index';

const paths = screenShotPaths.renderingPipelines;

for (const [option, preferSize] of [
  ['Prefer size over accuracy', true],
  ['Use norm 16 texture', false],
] as const) {
  test(`the volume preserves CT values and both views with ${option}`, async ({
    page,
  }) => {
    await visitExample(page, 'renderingPipelines');
    await changePipeline(page, option);

    const data = await page.evaluate(() => {
      const cs = window.cornerstone;
      const [volume] = cs.cache.getVolumes();
      return {
        preferSize: cs.getConfiguration().rendering.preferSizeOverAccuracy,
        layers: cs
          .getRenderingEngines()[0]
          .getViewports()
          .map((viewport) => {
            if (!(viewport instanceof cs.PlanarViewport)) {
              throw new Error('Expected planar CT views');
            }
            return viewport.getRenderPlan().map((layer) => layer.draw);
          }),
        dimensions: volume.dimensions,
        length: volume.voxelManager.getScalarDataLength(),
        sample: volume.voxelManager.getAtIndex(250 * 512 + 243),
      };
    });
    const draw = isCompatibilityMode() ? 'canvas' : 'webgl';
    expect(data).toEqual({
      preferSize,
      layers: [[draw], [draw]],
      dimensions: [512, 512, 135],
      length: 512 * 512 * 135,
      sample: 149,
    });
    // Both settings show the same CT. Use the same references for both.
    await checkForCanvasSnapshot(page, '', paths.axial, 0);
    await checkForCanvasSnapshot(page, '', paths.sagittal, 1);
    // Keep the native layout for the screenshots. Before drawing, give
    // the 100 px gesture the same physical extent in a narrow phone pane.
    await page.evaluate(() => {
      const cs = window.cornerstone;
      const view = cs.getRenderingEngines()[0].getViewport('CT_AXIAL_STACK');
      if (!(view instanceof cs.PlanarViewport))
        throw new Error('Expected the axial CT');
      const { clientWidth, clientHeight } = view.element;
      view.setScale(512 / Math.min(clientWidth, clientHeight));
      view.render();
    });
    await measureEllipse(page, { mean: -334, max: 1136 });
  });
}

test('the stack keeps its pixels and tools when switching to CPU', async ({
  page,
}) => {
  await visitExample(page, 'renderingPipelinesCPU');
  await changePipeline(page, 'CPU Rendering');
  const mode = await page.evaluate(() => {
    const cs = window.cornerstone;
    const viewport = cs.getRenderingEngines()[0].getViewport('CT_STACK');
    if (!(viewport instanceof cs.PlanarViewport)) {
      throw new Error('Expected a planar CT view');
    }
    return {
      backend: cs.getEffectiveRenderBackend(),
      layers: viewport.getRenderPlan().map((layer) => layer.draw),
    };
  });
  expect(mode).toEqual({ backend: 'cpu', layers: ['canvas'] });
  await checkForCanvasSnapshot(page, '', paths.cpu, 0);
  await measureEllipse(page, { mean: -283, max: 1316 });
});

async function changePipeline(page: Page, name: string) {
  // Each change replaces the rendering engine and loads the data again.
  await page.getByRole('combobox').selectOption(name);
  await waitForViewportsRendered(page);
}

async function measureEllipse(
  page: Page,
  expected: { mean: number; max: number }
) {
  await simulateDrag(page, getVisibleViewportCanvas(page, 0), { steps: 6 });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const records = window.cornerstoneTools.annotation.state.getAnnotations(
          {
            toolName: 'EllipticalROI',
          }
        );
        if (records.length !== 1) return;
        return Object.values(records[0].data.cachedStats ?? {})[0];
      })
    )
    .toMatchObject({
      Modality: 'CT',
      min: -1024,
      mean: expect.closeTo(expected.mean, -1),
      max: expected.max,
      // The drag covers 100 pixels on each axis at 0.976562 mm per pixel.
      area: expect.closeTo(Math.PI * (100 * 0.976562) ** 2, 1),
    });
}
