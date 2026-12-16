import { displaySetRegistry, Enums, volumeLoader } from '@cornerstonejs/core';
import {
  context,
  Enums as ToolEnums,
  segmentation,
} from '@cornerstonejs/tools';
import { preparePetCtMask } from '../../../../utils/demo/helpers/petCtMask';
import { addToggleButtonToToolbar } from '../../../../utils/demo/helpers';

async function run() {
  const { ct, pet, ctImageIds, petImageIds } = await preparePetCtMask(
    'Show a CT mask on PET',
    'Paint in sagittal CT, then turn on Show mask on PET. Paint in either view. Both use the same CT mask.'
  );
  const segmentationId = 'SEGMENTATION';
  const volumeId = 'VOLUME_ID';
  const ctVolume = await volumeLoader.createAndCacheVolume(volumeId, {
    imageIds: ctImageIds,
  });
  ctVolume.load();
  displaySetRegistry.add('ct', { imageIds: ctImageIds, volumeId });
  displaySetRegistry.add('pet', { imageIds: petImageIds });
  await Promise.all([
    ct.setDisplaySets({
      displaySetId: 'ct',
      options: { orientation: Enums.OrientationAxis.SAGITTAL },
    }),
    pet.setDisplaySets({
      displaySetId: 'pet',
      options: { initialImageIdIndex: 70 },
    }),
  ]);

  const mask = volumeLoader.createAndCacheDerivedLabelmapVolume(volumeId, {
    volumeId: 'SEGMENTATION_VOLUME_ID',
  });
  segmentation.addSegmentations([
    {
      segmentationId,
      source: { displaySetId: 'ct' },
      representation: {
        type: ToolEnums.SegmentationRepresentations.Labelmap,
        data: { volumeId: mask.volumeId },
      },
    },
  ]);
  for (const viewport of [ct, pet]) {
    context
      .forViewport(viewport)
      .configure({ activeSegmentationId: segmentationId });
    viewport.render();
  }

  // Change just the local eye. No copy or second registration is needed.
  const onPet = segmentation.get(segmentationId).display.forViewport(pet);
  onPet.setVisible(false);
  addToggleButtonToToolbar({
    id: 'show-pet-mask',
    title: 'Show mask on PET',
    onClick: (visible) => onPet.setVisible(visible),
  });
}

run();
