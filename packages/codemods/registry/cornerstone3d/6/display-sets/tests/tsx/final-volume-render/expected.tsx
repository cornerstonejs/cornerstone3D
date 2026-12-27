import {
  RenderingEngine,
  volumeLoader,
  displaySetRegistry,
} from '@cornerstonejs/core';

export const setup = async (imageIds: string[]) => {
  const engine = new RenderingEngine('engine');
  const pane = engine.getViewport('axial');
  const volumeId = 'series';
  await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
  displaySetRegistry.add(volumeId, {
    imageIds,
    volumeId,
  });
  await pane.setDisplaySets({ displaySetId: volumeId });
  pane.render()
  // Done.
};
