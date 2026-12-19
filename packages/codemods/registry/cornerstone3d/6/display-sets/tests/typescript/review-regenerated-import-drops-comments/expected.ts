import {
  displaySetRegistry,
  utilities,
  RenderingEngine,
  /* retain this license */
  Enums, // eslint-disable-line
} from '@cornerstonejs/core';

const renderingEngine = new RenderingEngine('engine');

export async function show(ids: string[]) {
  const viewport = renderingEngine.getViewport('CT');

  const displaySetId = utilities.uuidv4();
  const descriptor = { imageIds: ids };
  displaySetRegistry.add(displaySetId, descriptor);
  try {
    await viewport.setDisplaySets({ displaySetId });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId) === descriptor) displaySetRegistry.remove(displaySetId);
    throw error;
  }

  return Enums;
}
