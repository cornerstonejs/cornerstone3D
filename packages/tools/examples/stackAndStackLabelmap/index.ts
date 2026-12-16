import { displaySetRegistry, imageLoader } from '@cornerstonejs/core';
import {
  context,
  Enums as ToolEnums,
  segmentation,
  utilities,
} from '@cornerstonejs/tools';
import { preparePetCtMask } from '../../../../utils/demo/helpers/petCtMask';

async function run() {
  const { ct, pet, ctImageIds, petImageIds } = await preparePetCtMask(
    'Share a frame-based labelmap',
    'The acquired CT and PET images have different spacing. Each CT image owns a mask frame. Paint in either view to edit that same labelmap.'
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
    context
      .forViewport(viewport)
      .configure({ activeSegmentationId: segmentationId });
    viewport.render();
  }
}

run();
