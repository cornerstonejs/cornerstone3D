import {
  RenderingEngine,
  type PlanarViewport,
  displaySetRegistry,
  utilities,
} from '@cornerstonejs/core';

export async function display(imageIds: string[]) {
  const engine = new RenderingEngine('engine');
  const viewport = engine.getViewport('stack');
  const displaySetId = utilities.uuidv4();
  const descriptor = { imageIds };
  displaySetRegistry.add(displaySetId, descriptor);
  try {
    await viewport.setDisplaySets({ displaySetId });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId) === descriptor) displaySetRegistry.remove(displaySetId);
    throw error;
  }
  engine.render();
}

export async function differentEngine(imageIds: string[]) {
  const engine = new RenderingEngine('engine');
  const other = new RenderingEngine('other');
  const viewport = engine.getViewport('stack');
  viewport.setStack(imageIds);
  other.render();
}

export function synchronous(viewport: PlanarViewport, ids: string[]) {
  viewport.setStack(ids);
  viewport.render();
}

export async function moreWork(viewport: PlanarViewport, ids: string[]) {
  viewport.setStack(ids);
  viewport.render();
  afterRender();
}
