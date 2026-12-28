import {
  RenderingEngine,
  displaySetRegistry,
  utilities,
} from '@cornerstonejs/core';

const engineA = new RenderingEngine('A');
const engineB = new RenderingEngine('B');

export async function show(seriesA: string[], seriesB: string[]) {
  const viewport = engineA.getViewport('axial');
  const twin = engineB.getViewport('axial');

  const displaySetId = utilities.uuidv4();
  const descriptor = { imageIds: seriesA };
  displaySetRegistry.add(displaySetId, descriptor);
  try {
    await viewport.setDisplaySets({ displaySetId });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId) === descriptor) displaySetRegistry.remove(displaySetId);
    throw error;
  }
  const displaySetId2 = utilities.uuidv4();
  const descriptor2 = { imageIds: seriesB };
  displaySetRegistry.add(displaySetId2, descriptor2);
  try {
    await viewport.setDisplaySets({ displaySetId: displaySetId2, options: { initialImageIdIndex: 3 } });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId2) === descriptor2) displaySetRegistry.remove(displaySetId2);
    throw error;
  }
  const displaySetId3 = utilities.uuidv4();
  const descriptor3 = { imageIds: seriesA };
  displaySetRegistry.add(displaySetId3, descriptor3);
  try {
    await twin.setDisplaySets({ displaySetId: displaySetId3 });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId3) === descriptor3) displaySetRegistry.remove(displaySetId3);
    throw error;
  }
  const imageIds = getSeries();
  const displaySetId4 = utilities.uuidv4();
  const descriptor4 = { imageIds };
  displaySetRegistry.add(displaySetId4, descriptor4);
  try {
    await viewport.setDisplaySets({ displaySetId: displaySetId4, options: { initialImageIdIndex: 1 } });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId4) === descriptor4) displaySetRegistry.remove(displaySetId4);
    throw error;
  }
}

declare function getSeries(): string[];
