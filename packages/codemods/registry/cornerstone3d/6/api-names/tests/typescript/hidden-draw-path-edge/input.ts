import { Enums, getRenderingEngine } from '@cornerstonejs/core';
import type { PlanarViewport } from '@cornerstonejs/core';

const title = 'The pane’s images, then their volume’s cut';

export async function show(displaySetId: string, sagittal: boolean) {
  const viewport = getRenderingEngine('engine').getViewport<PlanarViewport>('CT');

  await viewport.setDisplaySets({ displaySetId });

  const moved = await viewport.ensureVolume();

  if (await viewport.ensureVolume(displaySetId)) {
    viewport.render();
  }

  viewport.ensureVolume().then(() => viewport.render());
  await viewport.ensureVolume?.();
  void viewport.ensureVolume();
  viewport.ensureVolume();

  if (sagittal) {
    await viewport.ensureVolume();
  }

  if (viewport.type === Enums.ViewportType.PLANAR) {
    await viewport.ensureVolume();
  } else {
    viewport.render();
  }

  if (viewport.type === Enums.ViewportType.PLANAR) {
    await viewport.ensureVolume();
    viewport.render();
  }

  await viewport.setDisplaySets({ displaySetId }); await viewport.ensureVolume();

  return [moved, title];
}
