import { Enums, RenderingEngine, displaySetRegistry } from '@cornerstonejs/core';
import type { PlanarViewport } from '@cornerstonejs/core';

const displaySetId = 'ct';
const ptDisplaySetId = 'pt';

async function run(imageIds: string[], ptImageIds: string[]) {
  const renderingEngine = new RenderingEngine('engine');

  displaySetRegistry.add(displaySetId, { imageIds });
  displaySetRegistry.add(ptDisplaySetId, { imageIds: ptImageIds });

  const stack = renderingEngine.getViewport<PlanarViewport>('STACK');

  await stack.setDisplaySets({ displaySetId });
  await stack.setDisplaySets({
    displaySetId,
    options: {
      initialImageIdIndex: 3,
    },
  });

  const sagittal = renderingEngine.getViewport<PlanarViewport>('SAGITTAL');

  await sagittal.setDisplaySets(
    {
      displaySetId,
      options: {
        orientation: Enums.OrientationAxis.SAGITTAL,
      },
    },
    {
      displaySetId: ptDisplaySetId,
      options: { role: 'overlay' },
    }
  );

  const acquisition = renderingEngine.getViewport<PlanarViewport>('ACQUISITION');

  await acquisition.setDisplaySets({ displaySetId });
  await acquisition.ensureVolume();
  await acquisition.setDisplaySets(
    {
      displaySetId,
      options: {
        orientation: Enums.OrientationAxis.ACQUISITION,
        initialImageIdIndex: 2,
      },
    },
    { displaySetId: ptDisplaySetId }
  );
  await acquisition.ensureVolume();
  await acquisition.addDisplaySet(ptDisplaySetId);
  await acquisition.ensureVolume(ptDisplaySetId);
  await acquisition.addDisplaySet(ptDisplaySetId, {
    orientation: 'coronal',
    role: 'overlay',
  });
}

run(['a', 'b'], ['c', 'd']);
