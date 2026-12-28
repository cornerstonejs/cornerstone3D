import type { PlanarViewport, VolumeViewport3D } from '@cornerstonejs/core';
import { RenderingEngine, volumeLoader } from '@cornerstonejs/core';

async function run(imageIds: string[]) {
  const renderingEngine = new RenderingEngine('engine');
  const volumeId = 'cornerstoneStreamingImageVolume:CT';
  const volume = await volumeLoader.createAndCacheVolume(volumeId, {
    imageIds,
  });

  volume.load();

  const planar = renderingEngine.getViewport<PlanarViewport>('CT_AXIAL');

  await planar.setVolumes([{ volumeId }]);
  planar.render();

  const threeD = renderingEngine.getViewport<VolumeViewport3D>('CT_3D');

  await threeD.setVolumes([{ volumeId }]);

  const unknown = renderingEngine.getViewport('CT_ANY');

  await unknown.setVolumes([{ volumeId }]);

  await renderingEngine.getViewport('CT_CHAINED').setVolumes([{ volumeId }]);
}

run(['a', 'b']);
