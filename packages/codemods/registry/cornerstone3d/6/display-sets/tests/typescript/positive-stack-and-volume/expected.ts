import type { PlanarViewport } from '@cornerstonejs/core';
import {
  RenderingEngine,
  volumeLoader,
  displaySetRegistry,
  utilities,
} from '@cornerstonejs/core';

async function run(imageIds: string[]) {
  const renderingEngine = new RenderingEngine('engine');
  const viewport = renderingEngine.getViewport<PlanarViewport>('CT_STACK');
  const stack = [imageIds[0]];

  const displaySetId = utilities.uuidv4();
  const descriptor = { imageIds: stack };
  displaySetRegistry.add(displaySetId, descriptor);
  try {
    await viewport.setDisplaySets({ displaySetId });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId) === descriptor) displaySetRegistry.remove(displaySetId);
    throw error;
  }
  viewport.render();

  const secondViewport =
    renderingEngine.getViewport<PlanarViewport>('CT_STACK_2');

  secondViewport.setStack(imageIds, 50);

  const volumeId = 'cornerstoneStreamingImageVolume:CT';
  const volume = await volumeLoader.createAndCacheVolume(volumeId, {
    imageIds,
  });

  volume.load();

  const volumeViewport =
    renderingEngine.getViewport<PlanarViewport>('CT_AXIAL');

  displaySetRegistry.add(volumeId, {
    imageIds,
    volumeId,
  });
  await volumeViewport.setDisplaySets({ displaySetId: volumeId });
  volumeViewport.render();
}

run(['a', 'b']);
