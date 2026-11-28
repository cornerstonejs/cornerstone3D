import type { PlanarViewport, VolumeViewport3D } from '@cornerstonejs/core';
import {
  RenderingEngine,
  volumeLoader,
  displaySetRegistry,
  Enums,
} from '@cornerstonejs/core';

async function run(imageIds: string[]) {
  const renderingEngine = new RenderingEngine('engine');
  const volumeId = 'cornerstoneStreamingImageVolume:CT';
  const volume = await volumeLoader.createAndCacheVolume(volumeId, {
    imageIds,
  });

  volume.load();

  const planar = renderingEngine.getViewport<PlanarViewport>('CT_AXIAL');

  displaySetRegistry.add(volumeId, {
    imageIds,
    volumeId,
  });
  await planar.setDisplaySets({ displaySetId: volumeId });
  await planar.ensureVolume();
  planar.render();

  const threeD = renderingEngine.getViewport<VolumeViewport3D>('CT_3D');

  displaySetRegistry.add(volumeId, {
    imageIds,
    volumeId,
  });
  await threeD.setDisplaySets({ displaySetId: volumeId });

  const unknown = renderingEngine.getViewport('CT_ANY');

  displaySetRegistry.add(volumeId, {
    imageIds,
    volumeId,
  });
  await unknown.setDisplaySets({ displaySetId: volumeId });
  if (unknown.type === Enums.ViewportType.PLANAR) {
    await unknown.ensureVolume();
  }

  await renderingEngine.getViewport('CT_CHAINED').setVolumes([{ volumeId }]);
}

run(['a', 'b']);
