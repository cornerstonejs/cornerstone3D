import { displaySetRegistry, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';

export async function getterInTheList(
  first: Types.IViewport,
  second: Types.IViewport
) {
  let viewport = first;
  const holder = {
    get images() {
      viewport = second;

      return ['image'];
    },
  };

  const viewport2 = viewport as Types.IStackViewport;
  const imageIds2 = holder.images;
  const displaySetId = utilities.uuidv4();
  const descriptor = { imageIds: imageIds2 };
  displaySetRegistry.add(displaySetId, descriptor);
  try {
    await viewport2.setDisplaySets({ displaySetId });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId) === descriptor) displaySetRegistry.remove(displaySetId);
    throw error;
  }
}

export async function callInTheIndex(
  first: Types.IViewport,
  second: Types.IViewport,
  imageIds: string[]
) {
  let viewport = first;
  const pick = () => {
    viewport = second;

    return 0;
  };

  const viewport3 = viewport as Types.IStackViewport;
  const displaySetId2 = utilities.uuidv4();
  const descriptor2 = { imageIds };
  displaySetRegistry.add(displaySetId2, descriptor2);
  try {
    await viewport3.setDisplaySets({ displaySetId: displaySetId2, options: { initialImageIdIndex: pick() } });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId2) === descriptor2) displaySetRegistry.remove(displaySetId2);
    throw error;
  }
}

export async function writtenParameter(
  viewport: Types.IViewport,
  next: () => string[]
) {
  const viewport4 = viewport as Types.IStackViewport;
  const imageIds3 = next();
  const displaySetId3 = utilities.uuidv4();
  const descriptor3 = { imageIds: imageIds3 };
  displaySetRegistry.add(displaySetId3, descriptor3);
  try {
    await viewport4.setDisplaySets({ displaySetId: displaySetId3 });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId3) === descriptor3) displaySetRegistry.remove(displaySetId3);
    throw error;
  }
  viewport = undefined;
}

export async function plainArguments(
  first: Types.IViewport,
  imageIds: string[]
) {
  let viewport = first;

  const displaySetId4 = utilities.uuidv4();
  const descriptor4 = { imageIds };
  displaySetRegistry.add(displaySetId4, descriptor4);
  try {
    await (viewport as Types.IStackViewport).setDisplaySets({ displaySetId: displaySetId4, options: { initialImageIdIndex: 2 } });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId4) === descriptor4) displaySetRegistry.remove(displaySetId4);
    throw error;
  }
  viewport = undefined;
}
