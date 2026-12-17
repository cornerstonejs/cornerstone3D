import {
  RenderingEngine,
  displaySetRegistry,
  utilities,
} from '@cornerstonejs/core';

const engine = new RenderingEngine('engine');

export async function fromGetter(model: { imageIds: string[] }) {
  const viewport = engine.getViewport('getter');
  const imageIds2 = model.imageIds;
  const displaySetId = utilities.uuidv4();
  const descriptor = { imageIds: imageIds2 };
  displaySetRegistry.add(displaySetId, descriptor);
  try {
    await viewport.setDisplaySets({ displaySetId });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId) === descriptor) displaySetRegistry.remove(displaySetId);
    throw error;
  }
}

export async function fromIndex(series: string[][], index: number) {
  const viewport = engine.getViewport('index');
  const imageIds3 = series[index];
  const displaySetId2 = utilities.uuidv4();
  const descriptor2 = { imageIds: imageIds3 };
  displaySetRegistry.add(displaySetId2, descriptor2);
  try {
    await viewport.setDisplaySets({ displaySetId: displaySetId2, options: { initialImageIdIndex: index } });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId2) === descriptor2) displaySetRegistry.remove(displaySetId2);
    throw error;
  }
}

export async function fromArrayOfReads(model: { first: string }) {
  const viewport = engine.getViewport('array');
  const imageIds4 = [model.first, 'b'];
  const displaySetId3 = utilities.uuidv4();
  const descriptor3 = { imageIds: imageIds4 };
  displaySetRegistry.add(displaySetId3, descriptor3);
  try {
    await viewport.setDisplaySets({ displaySetId: displaySetId3 });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId3) === descriptor3) displaySetRegistry.remove(displaySetId3);
    throw error;
  }
}

export async function fromSpread(ids: string[]) {
  const viewport = engine.getViewport('spread');
  const imageIds5 = [...ids];
  const displaySetId4 = utilities.uuidv4();
  const descriptor4 = { imageIds: imageIds5 };
  displaySetRegistry.add(displaySetId4, descriptor4);
  try {
    await viewport.setDisplaySets({ displaySetId: displaySetId4 });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId4) === descriptor4) displaySetRegistry.remove(displaySetId4);
    throw error;
  }
}

export async function fromName(imageIds: string[]) {
  const viewport = engine.getViewport('name');
  const displaySetId5 = utilities.uuidv4();
  const descriptor5 = { imageIds };
  displaySetRegistry.add(displaySetId5, descriptor5);
  try {
    await viewport.setDisplaySets({ displaySetId: displaySetId5, options: { initialImageIdIndex: 2 } });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId5) === descriptor5) displaySetRegistry.remove(displaySetId5);
    throw error;
  }
}
