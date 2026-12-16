import {
  getEnabledElement,
  type Types,
  displaySetRegistry,
  utilities,
} from '@cornerstonejs/core';

interface Holder {
  viewport: Types.IViewport;
  images: string[];
}

export async function fromGetter(holder: Holder) {
  const viewport = holder.viewport as Types.IStackViewport;
  const imageIds = holder.images;
  const displaySetId = utilities.uuidv4();
  const descriptor = { imageIds };
  displaySetRegistry.add(displaySetId, descriptor);
  try {
    await viewport.setDisplaySets({ displaySetId, options: { initialImageIdIndex: 1 } });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId) === descriptor) displaySetRegistry.remove(displaySetId);
    throw error;
  }
}

export async function fromEnabledElement(
  element: HTMLDivElement,
  ids: string[]
) {
  const enabledElement = getEnabledElement(element);

  const viewport2 = enabledElement.viewport;
  const displaySetId2 = utilities.uuidv4();
  const descriptor2 = { imageIds: ids };
  displaySetRegistry.add(displaySetId2, descriptor2);
  try {
    await viewport2.setDisplaySets({ displaySetId: displaySetId2 });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId2) === descriptor2) displaySetRegistry.remove(displaySetId2);
    throw error;
  }
}
