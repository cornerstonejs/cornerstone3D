import { displaySetRegistry, Enums, volumeLoader } from '@cornerstonejs/core';
import { Enums as ToolEnums, segmentation } from '@cornerstonejs/tools';
import { preparePetCtMask } from '../../../../utils/demo/helpers/petCtMask';
import { addToggleButtonToToolbar } from '../../../../utils/demo/helpers';

async function run() {
  const { ct, pet, ctImageIds, petImageIds } = await preparePetCtMask(
    'Show and edit a CT mask on PET',
    'Paint in sagittal CT, then turn on Show mask on PET. Paint in either view: the brush maps each stroke to the same CT mask in world coordinates, even on the axial PET.',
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
  const volumeId = 'VOLUME_ID';
  const ctVolume = await volumeLoader.createAndCacheVolume(volumeId, {
    imageIds: ctImageIds,
  });
  ctVolume.load();
  displaySetRegistry.add('ct', { imageIds: ctImageIds, volumeId });
  const petVolume = await volumeLoader.createAndCacheVolume('PT_VOLUME_ID', {
    imageIds: petImageIds,
  });
  petVolume.load();
  displaySetRegistry.add('pet', {
    imageIds: petImageIds,
    volumeId: petVolume.volumeId,
  });
  await Promise.all([
    ct.setDisplaySets({
      displaySetId: 'ct',
      options: { orientation: Enums.OrientationAxis.SAGITTAL },
    }),
    pet.setDisplaySets({
      displaySetId: 'pet',
      options: { orientation: Enums.OrientationAxis.AXIAL },
    }),
  ]);

  const mask = volumeLoader.createAndCacheDerivedLabelmapVolume(volumeId, {
    volumeId: 'SEGMENTATION_VOLUME_ID',
  });
  // The CT and PET views share the frame of reference, so both match the scope.
  // With 'source', they use the Labelmap supplied here.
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
