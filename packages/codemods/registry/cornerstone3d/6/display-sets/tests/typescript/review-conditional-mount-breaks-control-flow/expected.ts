import {
  RenderingEngine,
  volumeLoader,
  displaySetRegistry,
  utilities,
} from '@cornerstonejs/core';

const renderingEngine = new RenderingEngine('engine');

export async function show(ok: boolean, ids: string[], fallback: () => void) {
  const viewport = renderingEngine.getViewport('CT');

  if (ok) {
    const displaySetId = utilities.uuidv4();
    const descriptor = { imageIds: ids };
    displaySetRegistry.add(displaySetId, descriptor);
    try {
      await viewport.setDisplaySets({ displaySetId });
    } catch (error) {
      if (displaySetRegistry.get(displaySetId) === descriptor) displaySetRegistry.remove(displaySetId);
      throw error;
    }
  }
  else fallback();

  for (const id of ids) viewport.setStack([id], 0);

  const volumeId = 'volume';

  await volumeLoader.createAndCacheVolume(volumeId, { imageIds: ids });

  if (ok) viewport.setVolumes([{ volumeId }]);
}
