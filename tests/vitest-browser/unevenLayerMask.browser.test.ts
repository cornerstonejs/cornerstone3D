import { expect, test } from 'vitest';
import {
  displaySetRegistry,
  Enums as Core,
  imageLoader,
  metaData,
  type Types,
} from '@cornerstonejs/core';
import { context, Enums, segmentation } from '@cornerstonejs/tools';
import { registerFakeImageStack, renderAndWait, setupTools } from './harness';
import { readScreen } from './harness/screenPixels';

/**
 * The mask of a PET over a CT with an image each 1 mm. The mask of the PET image
 * at p mm is p + 1 bars wide, so its width says which image it was made on.
 */
const cases = [
  ['each slice', [0, 1, 2, 3, 4, 5, 6, 7, 8]],
  ['a gap', [0, 1, 2, 5, 6, 7, 8]],
] as const;

for (const [name, places] of cases) {
  for (const renderBackend of ['cpu', 'gpu'] as const) {
    test(`the mask of a PET with ${name} shows over a CT where it was made, on the ${renderBackend}`, async () => {
      const size = 32;
      const stack = { sliceCount: 9, barWidth: 0 };
      const { viewport, imageIds, element, cleanup } = await setupTools({
        viewport: {
          skipDisplaySets: true,
          width: 256,
          height: 256,
          orientation: Core.OrientationAxis.ACQUISITION,
          stack,
        },
      });
      const pet = registerFakeImageStack({
        ...stack,
        name: 'pet',
        sliceCount: places.length,
        rows: size,
        columns: size,
        xSpacing: 64 / size,
        ySpacing: 64 / size,
      });
      const provider = (type: string, id: string) => {
        const index = pet.imageIds.indexOf(id);
        if (type === 'generalSeriesModule') {
          if (index >= 0) return { modality: 'PT', seriesInstanceUID: 'pt' };
          if (imageIds.includes(id))
            return { modality: 'CT', seriesInstanceUID: 'ct' };
        }
        if (type === 'imagePlaneModule' && index >= 0)
          return {
            rows: size,
            columns: size,
            imageOrientationPatient: [1, 0, 0, 0, 1, 0],
            rowCosines: [1, 0, 0],
            columnCosines: [0, 1, 0],
            imagePositionPatient: [0, 0, places[index]],
            pixelSpacing: [64 / size, 64 / size],
            rowPixelSpacing: 64 / size,
            columnPixelSpacing: 64 / size,
            sliceThickness: 1,
            frameOfReferenceUID: pet.options.frameOfReferenceUID,
          };
      };
      metaData.addProvider(provider, 20000);
      try {
        displaySetRegistry.add('ct', { imageIds });
        displaySetRegistry.add('pt', { imageIds: pet.imageIds });
        await viewport.setDisplaySets(
          { displaySetId: 'ct', options: { renderBackend } },
          { displaySetId: 'pt' }
        );
        viewport.setDisplaySetAppearance('ct', {
          voiRange: { lower: 1000, upper: 2000 },
        });
        viewport.setDisplaySetAppearance('pt', {
          voiRange: { lower: 1000, upper: 2000 },
        });
        await Promise.all(
          pet.imageIds.map((id) => imageLoader.loadAndCacheImage(id))
        );
        const frames = imageLoader.createAndCacheDerivedLabelmapImages(
          pet.imageIds
        );
        frames.forEach((frame, k) => {
          const step = size / 16;
          for (let y = 0; y < size; y++)
            for (let x = 0; x < (places[k] + 1) * step; x++)
              frame.voxelManager.setAtIJK(x, y, 0, 1);
        });
        const view = context.forViewport(viewport);
        view.setDefaultStyle('Labelmap', {
          renderOutline: false,
          renderFill: true,
          fillAlpha: 1,
          renderOutlineInactive: false,
          renderFillInactive: true,
          fillAlphaInactive: 1,
        });
        segmentation.addSegmentations([
          {
            segmentationId: 'mask',
            segments: { 1: { color: [0, 255, 0] as Types.RGB } },
            representation: {
              type: Enums.SegmentationRepresentations.Labelmap,
              data: {
                imageIds: frames.map((f) => f.imageId),
                referencedImageIds: pet.imageIds,
              },
            },
          },
        ]);
        segmentation
          .get('mask')
          ?.display.forViewport(viewport)
          .setRepresentation('Labelmap');
        const shownAt = async (slice: number) => {
          await renderAndWait(element, viewport);

          const pixel = await readScreen(element);
          let bars = 0;

          for (let x = 8; x < 256; x += 16) {
            if (pixel(x, 128)[1] > 120) {
              bars++;
            }
          }

          return `${slice}: ${bars ? bars - 1 : 'nothing'}`;
        };

        for (let slice = 0; slice < 9; slice++) {
          const isThere = (places as readonly number[]).includes(slice);

          await viewport.setImageIdIndex(slice);
          await expect
            .poll(() => shownAt(slice))
            .toBe(`${slice}: ${isThere ? slice : 'nothing'}`);
        }
      } finally {
        metaData.removeProvider(provider);
        pet.unregister();
        cleanup();
      }
    });
  }
}
