import { expect, type Page } from '@playwright/test';
import { getForcedTextureMode } from './createExampleUrl';

type RuntimeExpectation = {
  renderingEngineId: string;
  viewportId: string;
  constructorName: string;
  type: string;
  renderModesByDisplaySetId: Record<string, string>;
};

export async function expectViewportRuntime(
  page: Page,
  expectations: RuntimeExpectation[]
): Promise<void> {
  const results = await page.evaluate((items) => {
    return items.map((item) => {
      const engine = window.cornerstone?.getRenderingEngine?.(
        item.renderingEngineId
      );
      // This test checks the internal backend chosen for each binding.
      // Applications use the public render plan for this information.
      const viewport:
        | {
            type: string;
            getDisplaySetRenderMode?: (
              displaySetId: string
            ) => string | undefined;
          }
        | undefined = engine?.getViewport(item.viewportId);

      if (!viewport) {
        return {
          viewportId: item.viewportId,
          constructorName: undefined,
          type: undefined,
          renderModesByDisplaySetId: {},
          error: 'viewport-not-found',
        };
      }

      const renderModesByDisplaySetId = Object.fromEntries(
        Object.keys(item.renderModesByDisplaySetId).map((displaySetId) => [
          displaySetId,
          viewport.getDisplaySetRenderMode?.(displaySetId),
        ])
      );

      return {
        viewportId: item.viewportId,
        constructorName: viewport.constructor?.name,
        type: viewport.type,
        renderModesByDisplaySetId,
      };
    });
  }, expectations);

  results.forEach((result, index) => {
    const expected = expectations[index];

    expect(result.error, `${expected.viewportId} lookup`).toBeUndefined();
    expect(result.constructorName, `${expected.viewportId} constructor`).toBe(
      expected.constructorName
    );
    expect(result.type, `${expected.viewportId} type`).toBe(expected.type);
    expect(
      result.renderModesByDisplaySetId,
      `${expected.viewportId} render modes`
    ).toEqual(expected.renderModesByDisplaySetId);
  });
}

/** Default mode of a scalar plane on a device supporting both textures. */
export function getPlainVolumeSliceRenderMode(): string {
  return getForcedTextureMode() === '3d' ? 'vtkGpuVolumeSlice' : 'vtkCpuSlice';
}
