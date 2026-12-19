import {
  Enums,
  RenderingEngine,
  displaySetRegistry,
  utilities,
} from '@cornerstonejs/core';
import type { PlanarViewport, Types } from '@cornerstonejs/core';

const displaySetId = 'ct';
const ptDisplaySetId = 'pt';

async function run(imageIds: string[], ptImageIds: string[]) {
  const renderingEngine = new RenderingEngine('engine');

  displaySetRegistry.add(displaySetId, { imageIds });
  displaySetRegistry.add(ptDisplaySetId, { imageIds: ptImageIds });

  const viewport = renderingEngine.getViewport<PlanarViewport>('CT');

  await viewport.setDisplaySets({ displaySetId });
  await viewport.addDisplaySet(ptDisplaySetId, { role: 'overlay' });
  viewport.render();

  const any = renderingEngine.getViewport('ANY');

  await any.setDisplaySets({ displaySetId });

  const viewportIds = ['A', 'B'];
  const viewports = viewportIds.map((viewportId) =>
    renderingEngine.getViewport(viewportId)
  );

  await Promise.all(
    viewports.map(async (viewport) => {
      await viewport.setDisplaySets({ displaySetId });
    })
  );

  const mode: Types.ViewportContentMode = viewport.getCurrentMode();

  if (utilities.getViewportContentMode(any) === 'stack') {
    any.render();
  }

  return [
    mode,
    utilities.viewportIsInStackMode(viewport),
    utilities.viewportIsInVolumeMode(viewport),
  ];
}

run(['a', 'b'], ['c', 'd']);
