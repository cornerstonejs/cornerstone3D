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

const center: Types.Point3 = [32, 32, 4];
const beside: Types.Point3 = [32, 48, 4];
const green: Types.RGB = [0, 255, 0];
const blue: Types.RGB = [0, 0, 255];

function colorError(actual: number[], expected: number[]) {
  return Math.max(...actual.map((value, i) => Math.abs(value - expected[i])));
}

function addMask(imageIds: string[], segmentationId: string, color: Types.RGB) {
  const frames = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  for (const frame of frames) {
    for (let y = 28; y <= 36; y++) {
      for (let x = 28; x <= 36; x++) {
        frame.voxelManager.setAtIJK(x, y, 0, 1);
      }
    }
  }
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: { color } },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: frames.map((f) => f.imageId),
          referencedImageIds: imageIds,
        },
      },
    },
  ]);
  return segmentation.get(segmentationId);
}

for (const renderBackend of ['cpu', 'gpu'] as const) {
  for (const orientation of [
    Core.OrientationAxis.ACQUISITION,
    Core.OrientationAxis.SAGITTAL,
  ]) {
    test.each(['mask first', 'PET first'])(
      `draws a CT mask above PET on ${renderBackend} ${orientation}, %s`,
      async (order) => {
        const stack = { sliceCount: 9, barWidth: 0 };
        const { viewport, imageIds, element, cleanup } = await setupTools({
          viewport: {
            skipDisplaySets: true,
            width: 256,
            height: 256,
            orientation,
            stack,
          },
        });
        // A coarser PET grid must not change the placement of the CT mask.
        const pet = registerFakeImageStack({
          ...stack,
          name: 'pet',
          rows: 32,
          columns: 32,
          xSpacing: 2,
          ySpacing: 2,
        });
        let mr: ReturnType<typeof registerFakeImageStack> | undefined;
        const modality = (type: string, id: string) => {
          if (type !== 'generalSeriesModule') return;
          if (pet.imageIds.includes(id))
            return { modality: 'PT', seriesInstanceUID: 'pt' };
          if (imageIds.includes(id))
            return { modality: 'CT', seriesInstanceUID: 'ct' };
        };
        metaData.addProvider(modality, 20000);
        try {
          displaySetRegistry.add('ct', { imageIds });
          displaySetRegistry.add('pt', { imageIds: pet.imageIds });
          const options = { orientation, renderBackend };
          await viewport.setDisplaySets({ displaySetId: 'ct', options });
          if (order === 'PET first')
            await viewport.addDisplaySet('pt', options);
          const view = context.forViewport(viewport);
          view.setDefaultStyle('Labelmap', {
            renderOutline: false,
            renderFill: true,
            fillAlpha: 0.5,
            renderOutlineInactive: false,
            renderFillInactive: true,
            fillAlphaInactive: 0.5,
          });
          const mask = addMask(imageIds, 'mask', green).display.forViewport(
            viewport
          );
          view.configure({ activeSegmentationId: 'mask' });
          const maskCount = () =>
            viewport.getActors().filter((a) => a.representationUID).length;
          await expect.poll(maskCount).toBe(1);
          if (order === 'mask first')
            await viewport.addDisplaySet('pt', options);
          viewport.setViewReference({
            ...viewport.getViewReference(),
            cameraFocalPoint: center,
          });
          viewport.setDisplaySetAppearance('ct', {
            voiRange: { lower: -128, upper: 128 },
          });

          const pixel = (world: Types.Point3) => {
            const canvas = viewport.getCanvas();
            const [x, y] = viewport.worldToCanvas(world);
            return Array.from(
              canvas
                .getContext('2d')
                .getImageData(
                  Math.round((x * canvas.width) / element.clientWidth),
                  Math.round((y * canvas.height) / element.clientHeight),
                  1,
                  1
                ).data
            ).slice(0, 3);
          };
          const draw = async (opacity: number) => {
            viewport.setDisplaySetAppearance('pt', {
              colormap: { name: 'hsv' },
              opacity,
              voiRange: { lower: 0, upper: 500 },
            });
            await renderAndWait(element, viewport);
            return pixel(beside);
          };
          const ct = await draw(0);
          const petColor = await draw(1);
          expect(viewport.getRenderPlan().map((layer) => layer.draw)).toEqual(
            Array(3).fill(renderBackend === 'cpu' ? 'canvas' : 'webgl')
          );
          expect(petColor[0] - petColor[2]).toBeGreaterThan(180);
          const overPet = petColor.map((c, i) => (c + green[i]) / 2);
          expect(colorError(pixel(center), overPet)).toBeLessThan(4);

          // Two half-opaque layers contribute equally and leave 25% of CT.
          const fused = await draw(0.5);
          const overFusion = ct.map((c, i) => c * 0.25 + overPet[i] * 0.75);
          expect(colorError(pixel(center), overFusion)).toBeLessThan(4);

          // Adding a second mask must include PET exactly once in the blend.
          const second = addMask(imageIds, 'second', blue).display.forViewport(
            viewport
          );
          await expect.poll(maskCount).toBe(2);
          await renderAndWait(element, viewport);
          const both = ct.map(
            (c, i) => c / 8 + ((petColor[i] + green[i] + blue[i]) * 7) / 24
          );
          expect(colorError(pixel(center), both)).toBeLessThan(4);
          second.setVisible(false);
          await expect
            .poll(() => colorError(pixel(center), overFusion))
            .toBeLessThan(4);
          mask.setVisible(false);
          await expect
            .poll(() => colorError(pixel(center), fused))
            .toBeLessThan(3);

          if (order === 'PET first') {
            // A second translucent image participates in the same weighted
            // blend as the PET and mask, even when their grids differ.
            mr = registerFakeImageStack({ ...stack, name: 'mr' });
            displaySetRegistry.add('mr', { imageIds: mr.imageIds });
            await viewport.addDisplaySet('mr', options);
            viewport.setDisplaySetAppearance('mr', {
              opacity: 1,
              voiRange: { lower: -256, upper: 64 },
            });
            const gray = await draw(0);
            viewport.setDisplaySetAppearance('mr', { opacity: 0.5 });
            const pair = await draw(0.5);
            const expected = ct.map(
              (c, i) => c / 4 + (3 * (petColor[i] + gray[i])) / 8
            );
            expect(colorError(pair, expected)).toBeLessThan(4);
            mask.setVisible(true);
            const triple = ct.map(
              (c, i) => c / 8 + (7 * (petColor[i] + gray[i] + green[i])) / 24
            );
            await expect
              .poll(() => colorError(pixel(center), triple))
              .toBeLessThan(4);
          }
        } finally {
          metaData.removeProvider(modality);
          mr?.unregister();
          pet.unregister();
          cleanup();
        }
      }
    );
  }
}
