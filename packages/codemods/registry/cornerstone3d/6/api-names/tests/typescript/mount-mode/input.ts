import { Enums, RenderingEngine, displaySetRegistry } from '@cornerstonejs/core';
import type { PlanarViewport } from '@cornerstonejs/core';

const displaySetId = 'ct';
const ptDisplaySetId = 'pt';

async function run(imageIds: string[], ptImageIds: string[]) {
  const renderingEngine = new RenderingEngine('engine');

  displaySetRegistry.add(displaySetId, { imageIds });
  displaySetRegistry.add(ptDisplaySetId, { imageIds: ptImageIds });

  const stack = renderingEngine.getViewport<PlanarViewport>('STACK');

  await stack.setDisplaySets({ displaySetId, options: { mode: 'stack' } });
  await stack.setDisplaySets({
    displaySetId,
    options: {
      mode: 'auto',
      initialImageIdIndex: 3,
    },
  });

  const sagittal = renderingEngine.getViewport<PlanarViewport>('SAGITTAL');

  await sagittal.setDisplaySets(
    {
      displaySetId,
      options: {
        mode: 'volume',
        orientation: Enums.OrientationAxis.SAGITTAL,
      },
    },
    {
      displaySetId: ptDisplaySetId,
      options: { mode: 'volume', role: 'overlay' },
    }
  );

  const acquisition = renderingEngine.getViewport<PlanarViewport>('ACQUISITION');

  await acquisition.setDisplaySets({ displaySetId, options: { mode: 'volume' } });
  await acquisition.setDisplaySets(
    {
      displaySetId,
      options: {
        orientation: Enums.OrientationAxis.ACQUISITION,
        mode: 'volume',
        initialImageIdIndex: 2,
      },
    },
    { displaySetId: ptDisplaySetId, options: { mode: 'volume' } }
  );
  await acquisition.addDisplaySet(ptDisplaySetId, { mode: 'volume' });
  await acquisition.addDisplaySet(ptDisplaySetId, {
    mode: 'volume',
    orientation: 'coronal',
    role: 'overlay',
  });
}

run(['a', 'b'], ['c', 'd']);
