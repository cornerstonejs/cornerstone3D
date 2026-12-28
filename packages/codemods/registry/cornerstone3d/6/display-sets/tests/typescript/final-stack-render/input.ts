import { RenderingEngine, type PlanarViewport } from '@cornerstonejs/core';

export async function display(imageIds: string[]) {
  const engine = new RenderingEngine('engine');
  const viewport = engine.getViewport('stack');
  viewport.setStack(imageIds);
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
