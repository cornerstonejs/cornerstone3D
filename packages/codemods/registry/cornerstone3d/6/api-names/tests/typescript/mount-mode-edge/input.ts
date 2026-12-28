import { RenderingEngine, displaySetRegistry } from '@cornerstonejs/core';
import type { PlanarViewport } from '@cornerstonejs/core';

function run(
  imageIds: string[],
  chosen: 'stack' | 'volume',
  other: { setDisplaySets(input: unknown): Promise<void> }
) {
  const renderingEngine = new RenderingEngine('engine');

  displaySetRegistry.add('ct', { imageIds });

  const viewport = renderingEngine.getViewport<PlanarViewport>('PLANAR');
  const options = { mode: 'volume' as const };

  viewport.setDisplaySets({ displaySetId: 'ct', options: { mode: chosen } });
  viewport
    .setDisplaySets({ displaySetId: 'ct', options: { mode: 'volume' } })
    .then(() => viewport.render());
  viewport.setDisplaySets({ displaySetId: 'ct', options });
  other.setDisplaySets({ displaySetId: 'ct', options: { mode: 'volume' } });

  return Promise.all([
    renderingEngine
      .getViewport<PlanarViewport>('A')
      .setDisplaySets({ displaySetId: 'ct', options: { mode: 'volume' } }),
    viewport.setDisplaySets({ displaySetId: 'ct', options: { mode: 'stack' } }),
  ]);
}

run(['a', 'b'], 'volume', {});
