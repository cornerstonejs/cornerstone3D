import { displaySetRegistry, Enums, volumeLoader } from '@cornerstonejs/core';
import { Enums as ToolEnums, segmentation } from '@cornerstonejs/tools';
import { preparePetCtMask } from '../../../../utils/demo/helpers/petCtMask';

async function run() {
  const { ct, pet, ctImageIds, petImageIds } = await preparePetCtMask(
    'Edit one mask across two series',
    'Compare sagittal CT with axial PET. The brush maps each stroke to the CT mask in world coordinates, even on the PET view.',
    // These are the built-in defaults. An app can omit them or set them once at startup.
    // Cornerstone also checks the frame of reference automatically.
    {
      tools: {
        display: {
          scope: {
            annotation: { displaySet: 'same', dimensionGroup: 'same' },
            segmentation: { dimensionGroup: 'same' },
          },
          defaultRepresentation: 'auto',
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
  // With 'auto', they use the Labelmap supplied here.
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
}

run();
