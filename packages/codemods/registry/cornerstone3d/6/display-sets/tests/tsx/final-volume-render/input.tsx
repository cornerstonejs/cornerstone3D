import { RenderingEngine, volumeLoader } from '@cornerstonejs/core';

export const setup = async (imageIds: string[]) => {
  const engine = new RenderingEngine('engine');
  const pane = engine.getViewport('axial');
  const volumeId = 'series';
  await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
  pane.setVolumes([{ volumeId }])
  pane.render()
  // Done.
};
