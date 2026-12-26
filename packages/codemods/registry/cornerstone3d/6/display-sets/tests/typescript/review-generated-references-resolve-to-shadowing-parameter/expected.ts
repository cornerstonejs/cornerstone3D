import {
  RenderingEngine,
  utilities,
  displaySetRegistry,
  utilities as coreUtilities,
} from '@cornerstonejs/core';

const renderingEngine = new RenderingEngine('engine');

export async function show(ids: string[], utilities: string) {
  const viewport = renderingEngine.getViewport('CT');

  const displaySetId = coreUtilities.uuidv4();
  const descriptor = { imageIds: ids };
  displaySetRegistry.add(displaySetId, descriptor);
  try {
    await viewport.setDisplaySets({ displaySetId });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId) === descriptor) displaySetRegistry.remove(displaySetId);
    throw error;
  }

  return utilities;
}

export const isStack = utilities.viewportIsInStackMode;
