import { Enums, RenderingEngine, displaySetRegistry } from '@cornerstonejs/core';
import type { PlanarViewport, VolumeViewport3D } from '@cornerstonejs/core';

const toolOptions = { mode: 'Active', bindings: [] };
const fill = { mode: 'volume' };

interface Scene {
  setDisplaySets(entry: { displaySetId: string; options: { mode: string } }): void;
}

async function run(imageIds: string[], scene: Scene) {
  const renderingEngine = new RenderingEngine('engine');

  displaySetRegistry.add('ct', { imageIds });

  const planar = renderingEngine.getViewport<PlanarViewport>('PLANAR');

  await planar.setDisplaySets({ displaySetId: 'ct' });
  await planar.setDisplaySets({
    displaySetId: 'ct',
    options: { orientation: Enums.OrientationAxis.SAGITTAL },
  });
  await planar.ensureVolume();

  const threeD = renderingEngine.getViewport<VolumeViewport3D>('3D');

  await threeD.setDisplaySets({ displaySetId: 'ct', options: { mode: 'volume' } });

  scene.setDisplaySets({ displaySetId: 'ct', options: { mode: 'volume' } });

  return [toolOptions, fill];
}

run(['a', 'b'], { setDisplaySets() {} });
