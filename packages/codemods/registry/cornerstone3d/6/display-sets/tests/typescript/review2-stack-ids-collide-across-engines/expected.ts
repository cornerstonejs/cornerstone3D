import {
  RenderingEngine,
  displaySetRegistry,
  utilities,
} from '@cornerstonejs/core';

const first = new RenderingEngine('a:b');
const second = new RenderingEngine('a');

export async function show(imageIds: string[]) {
  const left = first.getViewport('c');
  const right = second.getViewport('b:c');

  const displaySetId = utilities.uuidv4();
  const descriptor = { imageIds };
  displaySetRegistry.add(displaySetId, descriptor);
  try {
    await left.setDisplaySets({ displaySetId, options: { initialImageIdIndex: 0 } });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId) === descriptor) displaySetRegistry.remove(displaySetId);
    throw error;
  }
  const displaySetId2 = utilities.uuidv4();
  const descriptor2 = { imageIds };
  displaySetRegistry.add(displaySetId2, descriptor2);
  try {
    await right.setDisplaySets({ displaySetId: displaySetId2, options: { initialImageIdIndex: 5 } });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId2) === descriptor2) displaySetRegistry.remove(displaySetId2);
    throw error;
  }
}
