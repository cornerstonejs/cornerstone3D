import { RenderingEngine, volumeLoader } from '@cornerstonejs/core';
import type { PlanarViewport } from '@cornerstonejs/core';

export class Viewer {
  async setup(imageIds: string[]) {
    const engine = new RenderingEngine('engine');
    const viewport = engine.getViewport<PlanarViewport>('sagittal');
    const volumeId = 'series';
    const volume = await volumeLoader.createAndCacheVolume(volumeId, {
      imageIds,
    });

    volume.load();
    viewport.setVolumes([{ volumeId }]);

    // Render only after the view has data.
    viewport.render();
  }
}
