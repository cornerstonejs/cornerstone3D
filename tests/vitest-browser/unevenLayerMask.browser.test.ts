import { describe, expect, test } from 'vitest';
import {
  Enums as Core,
  imageLoader,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import { context, Enums, segmentation } from '@cornerstonejs/tools';
import { renderAndWait, setupTools } from './harness';
import {
  registerPlacedSeries,
  removePlacedSeries,
  turned,
} from './harness/placedSeries';
import { readScreen } from './harness/screenPixels';
import { wait } from './harness/wait';

/**
 * The mask of a PET over a CT with an image each 5 mm, in a field of 512 mm. The
 * mask of the PET image k is k + 1 bars wide, so its width says which image it
 * was made on.
 */
const { ACQUISITION, AXIAL } = Core.OrientationAxis;
const SLICE = 5;
const SLICES = 9;
const PANE = 256;
const FIELD = { size: 32, spacing: 16, thickness: SLICE };

async function open(
  slices: readonly number[],
  petOrientation: number[],
  options: { renderBackend: 'cpu' | 'gpu'; orientation: Core.OrientationAxis }
) {
  const opened = await setupTools({
    viewport: {
      skipDisplaySets: true,
      width: PANE,
      height: PANE,
      orientation: options.orientation,
    },
  });
  const { viewport, element } = opened;

  registerPlacedSeries('ct', {
    ...FIELD,
    places: Array.from({ length: SLICES }, (_, slice) => slice * SLICE),
    value: () => 0,
  });

  const pet = registerPlacedSeries('pt', {
    ...FIELD,
    places: slices.map((slice) => slice * SLICE),
    orientation: petOrientation,
    modality: 'PT',
    value: () => 0,
  });

  await viewport.setDisplaySets(
    { displaySetId: 'ct', options },
    { displaySetId: 'pt', options }
  );
  await Promise.all(
    pet.imageIds.map((id) => imageLoader.loadAndCacheImage(id))
  );

  const frames = imageLoader.createAndCacheDerivedLabelmapImages(pet.imageIds);

  frames.forEach((frame, k) => {
    for (let y = 0; y < FIELD.size; y++) {
      for (let x = 0; x < (slices[k] + 1) * 2; x++) {
        frame.voxelManager.setAtIJK(x, y, 0, 1);
      }
    }
  });
  context.forViewport(viewport).setDefaultStyle('Labelmap', {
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
          imageIds: frames.map((frame) => frame.imageId),
          referencedImageIds: pet.imageIds,
        },
      },
    },
  ]);
  segmentation
    .get('mask')
    ?.display.forViewport(viewport)
    .setRepresentation('Labelmap');

  return {
    viewport,
    /** The slices whose mask shows at the top, the middle and the bottom. */
    async shown() {
      await renderAndWait(element, viewport);

      const pixel = await readScreen(element);

      return [6, 128, 249]
        .map((y) => {
          let bars = 0;

          for (let x = 8; x < PANE; x += 16) {
            if (pixel(x, y)[1] > 120) {
              bars++;
            }
          }

          return bars ? bars - 1 : 'nothing';
        })
        .join(' ');
    },
    close() {
      opened.cleanup();
      removePlacedSeries();
    },
  };
}

async function goTo(viewport: PlanarViewport, slice: number) {
  if (viewport.getCurrentMode() === 'stack') {
    await viewport.setImageIdIndex(slice);
    return;
  }

  viewport.setViewState({
    slice: { kind: 'volumePoint', sliceWorldPoint: [0, 0, slice * SLICE] },
  });
}

const all = (shown: number | string) => `${shown} ${shown} ${shown}`;
const EACH = [0, 1, 2, 3, 4, 5, 6, 7, 8];
const GAP = [0, 1, 2, 5, 6, 7, 8];

for (const renderBackend of ['cpu', 'gpu'] as const) {
  for (const [source, orientation] of [
    ['acquired images', ACQUISITION],
    ['a reconstruction', AXIAL],
  ] as const) {
    const options = { renderBackend, orientation };

    test.each([
      ['each slice', EACH],
      ['a gap', GAP],
    ])(
      `the mask of a PET with %s shows over ${source} where it was made, on the ${renderBackend}`,
      async (_name, slices) => {
        const { viewport, shown, close } = await open(
          slices,
          turned('x', 0),
          options
        );

        try {
          for (const slice of EACH) {
            await goTo(viewport, slice);
            await expect
              .poll(shown)
              .toBe(all(slices.includes(slice) ? slice : 'nothing'));
          }

          if (orientation === AXIAL) {
            // The mask follows its PET, which has no slab.
            viewport.setDisplaySetAppearance('ct', {
              slabThickness: 2 * SLICE,
              blendMode: Core.BlendModes.MAXIMUM_INTENSITY_BLEND,
            });
            await goTo(viewport, 6);
            await expect.poll(shown).toBe(all(6));
          }
        } finally {
          close();
        }
      }
    );

    test(`the mask of a PET with a gap that was acquired a little turned shows whole over ${source}, on the ${renderBackend}`, async () => {
      for (const axis of ['x', 'y'] as const) {
        for (const angle of [0.00006, -0.001, 0.01, -0.1, 0.35, 1]) {
          const { viewport, shown, close } = await open(
            GAP,
            turned(axis, angle),
            options
          );

          try {
            await goTo(viewport, 2);
            await wait(30);
            await expect.poll(shown).toBe(all(angle === 1 ? 'nothing' : 2));
          } finally {
            close();
          }
        }
      }
    });
  }
}

/**
 * A PET with three time points. An image and its mask have as many bars as their
 * time point and slice say, the image in the upper half of the pane and the mask
 * in the lower half, so the two halves of a pane have to say the same.
 */
const TIME_POINTS = [1, 2, 3];
const PER_TIME_POINT = 5;
const barsOf = (time: number, slice: number) =>
  (time - 1) * PER_TIME_POINT + slice + 1;

async function openTimePoints(
  slices: readonly number[],
  masked: readonly number[],
  {
    over,
    ...options
  }: {
    over: boolean;
    renderBackend: 'cpu' | 'gpu';
    orientation: Core.OrientationAxis;
  }
) {
  const opened = await setupTools({
    viewport: {
      skipDisplaySets: true,
      width: PANE,
      height: PANE,
      orientation: options.orientation,
    },
  });
  const { viewport, element } = opened;
  const images = TIME_POINTS.flatMap((time) =>
    slices.map((slice) => ({ time, slice, bars: barsOf(time, slice) }))
  );

  registerPlacedSeries('ct', {
    ...FIELD,
    places: Array.from({ length: PER_TIME_POINT }, (_, slice) => slice * SLICE),
    value: () => 0,
  });

  const { imageIds } = registerPlacedSeries('pt', {
    ...FIELD,
    places: images.map(({ slice }) => slice * SLICE),
    phases: images.map(({ time }) => time),
    volumeId: 'cornerstoneStreamingDynamicImageVolume:pt',
    modality: 'PT',
    value: (index, column, row) =>
      row < FIELD.size / 2 && column < 2 * images[index].bars ? 255 : 0,
  });

  await viewport.setDisplaySets(
    ...[...(over ? ['ct'] : []), 'pt'].map((displaySetId) => ({
      displaySetId,
      options,
    }))
  );
  await Promise.all(imageIds.map((id) => imageLoader.loadAndCacheImage(id)));

  const sources = imageIds.filter((_, k) => masked.includes(images[k].time));
  const frames = imageLoader.createAndCacheDerivedLabelmapImages(sources);

  frames.forEach((frame, k) => {
    const { bars } = images[imageIds.indexOf(sources[k])];

    for (let y = FIELD.size / 2; y < FIELD.size; y++) {
      for (let x = 0; x < 2 * bars; x++) {
        frame.voxelManager.setAtIJK(x, y, 0, 1);
      }
    }
  });
  context.forViewport(viewport).setDefaultStyle('Labelmap', {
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
          imageIds: frames.map((frame) => frame.imageId),
          referencedImageIds: sources,
        },
      },
    },
  ]);
  segmentation
    .get('mask')
    ?.display.forViewport(viewport)
    .setRepresentation('Labelmap');

  return {
    async show(time: number, slice: number) {
      viewport.setViewState({ dimensionGroupNumber: time });
      await goTo(viewport, slice);
    },
    /** The bars of the image and of its mask. */
    async bars() {
      await renderAndWait(element, viewport);

      const pixel = await readScreen(element);
      const count = (y: number, channel: number) =>
        Array.from({ length: PANE / 16 }, (_, bar) =>
          pixel(8 + 16 * bar, y)[channel] > 120 ? 1 : 0
        ).reduce((sum: number, bar) => sum + bar, 0);

      return [count(PANE / 4, 0), count((3 * PANE) / 4, 1)];
    },
    close() {
      opened.cleanup();
      removePlacedSeries();
    },
  };
}

describe.each([
  ['alone', false, ACQUISITION],
  ['alone, as a reconstruction', false, AXIAL],
  ['over acquired images', true, ACQUISITION],
  ['over a reconstruction', true, AXIAL],
] as const)('A 4D PET %s', (_pane, over, orientation) => {
  describe.each([
    ['each slice', [0, 1, 2, 3, 4]],
    ['a gap', [0, 1, 3, 4]],
  ])('with %s', (_name, slices) => {
    test.each([
      ['cpu', 'all time points', TIME_POINTS],
      ['gpu', 'all time points', TIME_POINTS],
      ['cpu', 'time points 2 and 3', [2, 3]],
      ['gpu', 'time points 2 and 3', [2, 3]],
    ] as const)(
      'shows on the %s, of a mask of %s, the one of the image on display',
      async (renderBackend, _masked, masked) => {
        const { show, bars, close } = await openTimePoints(slices, masked, {
          renderBackend,
          orientation,
          over,
        });

        try {
          for (const time of [2, 3, 1]) {
            const image = barsOf(time, 3);

            await show(time, 3);
            await expect
              .poll(bars)
              .toEqual([image, masked.includes(time) ? image : 0]);
          }
        } finally {
          close();
        }
      }
    );
  });
});
