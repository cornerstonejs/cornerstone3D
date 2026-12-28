import { afterEach, expect, test } from 'vitest';
import { displaySetRegistry, Enums, metaData } from '@cornerstonejs/core';
import {
  createPlanarViewport,
  registerFakeImageStack,
  renderAndWait,
  type PlanarViewportContext,
} from './harness';
import { readScreen } from './harness/screenPixels';

const { ACQUISITION, SAGITTAL } = Enums.OrientationAxis;

/** The images of the layer in mm. The CT has an image each 1 mm from 0 to 11. */
const PLACES = [0, 1.3, 2, 2.7, 6, 7.25, 9.25, 11];
/** The value of the layer at each image of the CT, or none in the gap. */
const NOTHING = undefined;
const SHOWN = [0, 1.3, 2, 2.7, NOTHING, NOTHING, 6, 7.25, NOTHING, 9.25];
const WINDOW = { lower: 0, upper: 40 };
const greyOf = (place: number | undefined) =>
  place === undefined ? 0 : ((10 + PLACES.indexOf(place)) / WINDOW.upper) * 255;

let context: PlanarViewportContext | undefined;
let removeLayer: (() => void) | undefined;

afterEach(() => {
  removeLayer?.();
  context?.cleanup();
  context = undefined;
});

test.each(['cpu', 'gpu'] as const)(
  'a layer with a gap shows its images where they were acquired, over the source, on the %s',
  async (renderBackend) => {
    const stack = { sliceCount: 12, barWidth: 0 };

    context = await createPlanarViewport({
      skipDisplaySets: true,
      width: 128,
      height: 128,
      orientation: ACQUISITION,
      stack,
    });

    const { viewport, element, imageIds } = context;
    const layer = registerFakeImageStack({
      ...stack,
      name: 'layer',
      sliceCount: PLACES.length,
    });
    const provider = (type: string, imageId: string) => {
      const index = layer.imageIds.indexOf(imageId);

      if (type === 'imagePlaneModule' && index >= 0) {
        return {
          rows: 64,
          columns: 64,
          imageOrientationPatient: [1, 0, 0, 0, 1, 0],
          rowCosines: [1, 0, 0],
          columnCosines: [0, 1, 0],
          imagePositionPatient: [0, 0, PLACES[index]],
          pixelSpacing: [1, 1],
          rowPixelSpacing: 1,
          columnPixelSpacing: 1,
          sliceThickness: 1,
          frameOfReferenceUID: layer.options.frameOfReferenceUID,
        };
      }
    };

    metaData.addProvider(provider, 20000);
    removeLayer = () => {
      metaData.removeProvider(provider);
      layer.unregister();
    };
    displaySetRegistry.add('ct', { imageIds });
    displaySetRegistry.add('layer', { imageIds: layer.imageIds });
    await viewport.setDisplaySets(
      { displaySetId: 'ct', options: { renderBackend } },
      { displaySetId: 'layer' }
    );
    // The CT is black, so what shows is the layer.
    viewport.setDisplaySetAppearance('ct', {
      voiRange: { lower: 1000, upper: 2000 },
    });
    viewport.setDisplaySetAppearance('layer', { voiRange: WINDOW });

    const greyInTheMiddle = async () => (await readScreen(element))(64, 64)[0];

    for (const [index, place] of SHOWN.entries()) {
      await viewport.setImageIdIndex(index);
      await expect
        .poll(async () => {
          await renderAndWait(element, viewport);
          return Math.abs((await greyInTheMiddle()) - greyOf(place));
        })
        .toBeLessThanOrEqual(3);
    }

    // The source turns to its volume, and the layer has no such plane.
    await viewport.setImageIdIndex(2);
    viewport.setOrientation(SAGITTAL);
    await expect.poll(() => viewport.getCurrentMode()).toBe('volume');
    await renderAndWait(element, viewport);
    expect(await greyInTheMiddle()).toBeLessThanOrEqual(3);
    expect(viewport.getFidelityState().issues?.[0].code).toBe(
      'planeNotInLayer'
    );
  }
);
