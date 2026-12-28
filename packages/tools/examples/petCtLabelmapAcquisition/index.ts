import { displaySetRegistry, imageLoader } from '@cornerstonejs/core';
import {
  Enums as ToolEnums,
  segmentation,
  utilities,
} from '@cornerstonejs/tools';
import { preparePetCtMask } from '../../../../utils/demo/helpers/petCtMask';

async function run() {
  const { ct, pet, ctImageIds, petImageIds } = await preparePetCtMask(
    'Share a frame-based labelmap',
    'The acquired CT and PET images have different spacing. Each CT image owns a mask frame. Paint in either view to edit that same labelmap.',
    // These are the built-in defaults. An app can omit them or set them once at startup.
    // Cornerstone also checks the frame of reference automatically.
    {
      tools: {
        display: {
          scope: {
            annotation: { displaySet: 'same', dimensionGroup: 'same' },
            segmentation: { dimensionGroup: 'same' },
          },
          defaultRepresentation: 'source',
        },
      },
    }
  );
  const segmentationId = 'SEGMENTATION';
  displaySetRegistry.add('ct', { imageIds: ctImageIds });
  displaySetRegistry.add('pet', { imageIds: petImageIds });
  await Promise.all([
    ct.setDisplaySets({ displaySetId: 'ct' }),
    pet.setDisplaySets({ displaySetId: 'pet' }),
  ]);

  utilities.stackContextPrefetch.enable(ct.element);
  utilities.stackContextPrefetch.enable(pet.element);
  const frames = imageLoader.createAndCacheDerivedLabelmapImages(ctImageIds);
  // The CT and PET views share the frame of reference, so both match the scope.
  // With 'source', they use the Labelmap supplied here.
  segmentation.addSegmentations([
    {
      segmentationId,
      source: { displaySetId: 'ct' },
      representation: {
        type: ToolEnums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: frames.map((image) => image.imageId),
          referencedImageIds: ctImageIds,
        },
      },
    },
  ]);
  for (const viewport of [ct, pet]) {
    viewport.render();
  }
}

run();
