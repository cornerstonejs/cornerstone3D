import { afterEach, describe, expect, test } from 'vitest';
import { Enums, type Types } from '@cornerstonejs/core';
import {
  createPlanarViewport,
  renderAndWait,
  type PlanarViewportContext,
} from './harness';
import {
  registerPlacedSeries,
  removePlacedSeries,
  turned,
} from './harness/placedSeries';
import { readScreen } from './harness/screenPixels';
import { wait } from './harness/wait';

/**
 * A layer that is turned a little against the source, by its acquisition, by
 * the rounding of its orientation or by a turn of the view. The picture has no
 * depth, so the layer shows whole, or it does not show and the viewport says so.
 */

const { ACQUISITION, AXIAL } = Enums.OrientationAxis;
const SLICE = 5;
const PANE = 128;
/** 512 mm. */
const FIELD = { size: 64, spacing: 8 };
const EVEN = [0, 1, 2, 3, 4, 5, 6, 7].map((slice) => slice * SLICE);
const UNEVEN = [0, 1, 2, 3, 6, 7, 8, 11].map((slice) => slice * SLICE);
const ANGLES = [0, 0.00006, 0.001, 0.01, 0.1, 0.35, 1];
/** Up to here 512 mm by 512 mm move by less than half a slice of 5 mm. */
const LIMIT = 0.39;
/** The slice on display, and its grey in the layer. */
const SHOWN = 2;
const GREY = 100;

let context: PlanarViewportContext | undefined;

afterEach(() => {
  context?.cleanup();
  context = undefined;
  removePlacedSeries();
});

async function open(
  places: number[],
  layerOrientation: number[],
  options: object,
  layerOptions: object = {}
) {
  context = await createPlanarViewport({
    skipDisplaySets: true,
    width: PANE,
    height: PANE,
    orientation: ACQUISITION,
  });
  registerPlacedSeries('ct', {
    ...FIELD,
    places: EVEN,
    thickness: SLICE,
    value: () => 0,
  });
  registerPlacedSeries('layer', {
    ...FIELD,
    places,
    thickness: SLICE,
    orientation: layerOrientation,
    modality: 'MR',
    value: (index) => (places[index] === SHOWN * SLICE ? GREY : 200),
  });

  const { viewport } = context;

  await viewport.setDisplaySets(
    { displaySetId: 'ct', options },
    { displaySetId: 'layer', options: { ...options, ...layerOptions } }
  );
  viewport.setDisplaySetAppearance('ct', {
    voiRange: { lower: 1000, upper: 2000 },
  });
  viewport.setDisplaySetAppearance('layer', {
    voiRange: { lower: 0, upper: 255 },
  });

  return viewport;
}

/** The grey at the top, the middle, the bottom and the sides of the pane. */
async function greys(): Promise<number[]> {
  await renderAndWait(context.element, context.viewport);

  const pixel = await readScreen(context.element);

  return [
    [64, 6],
    [64, 64],
    [64, 121],
    [6, 64],
    [121, 64],
    [10, 10],
    [118, 118],
  ].map(([x, y]) => pixel(x, y)[0]);
}

async function expectWhole(isWhole: boolean) {
  const issues = () =>
    context.viewport.getFidelityState().issues?.map(({ code }) => code) ?? [];
  const isNear = (value: number, wanted: number) =>
    Math.abs(value - wanted) <= 12;

  await expect
    .poll(async () => {
      const seen = await greys();

      return (
        seen.every((grey) => isNear(grey, isWhole ? GREY : 0)) || String(seen)
      );
    })
    .toBe(true);
  expect(issues()).toEqual(isWhole ? [] : ['planeNotInLayer']);
}

const PATHS = [
  ['cpu', 'auto'],
  ['gpu', 'auto'],
  ['gpu', '3d'],
] as const;

describe.each(PATHS)('on the %s with texture mode %s', (backend, mode) => {
  const layerOptions = { textureMode: mode };

  test.each([
    ['even', EVEN],
    ['uneven', UNEVEN],
  ])(
    'an %s layer that was acquired turned shows whole',
    async (kind, places) => {
      for (const axis of ['x', 'y'] as const) {
        for (const angle of ANGLES.flatMap((a) => (a ? [a, -a] : [a]))) {
          // An even layer is cut at the plane, which then crosses its slices.
          if (kind === 'even' && Math.abs(angle) >= 0.1) {
            continue;
          }

          const viewport = await open(
            places,
            turned(axis, angle),
            { renderBackend: backend },
            layerOptions
          );

          await viewport.setImageIdIndex(SHOWN);
          await expectWhole(Math.abs(angle) < LIMIT);
          context.cleanup();
          removePlacedSeries();
        }
      }
    }
  );

  test('an uneven layer shows whole when the view of the source is turned', async () => {
    const viewport = await open(
      UNEVEN,
      turned('x', 0),
      { renderBackend: backend, orientation: AXIAL },
      layerOptions
    );

    for (const axis of ['x', 'y'] as const) {
      for (const angle of ANGLES.flatMap((a) => (a ? [a, -a] : [a]))) {
        const [a, b, c, d, e, f] = turned(axis, angle);

        viewport.setViewState({
          orientation: {
            viewPlaneNormal: [
              -(b * f - c * e),
              -(c * d - a * f),
              -(a * e - b * d),
            ],
            viewUp: [-d, -e, -f],
          },
          slice: {
            kind: 'volumePoint',
            sliceWorldPoint: [0, 0, SHOWN * SLICE] as Types.Point3,
          },
        });
        await wait(60);
        await expectWhole(Math.abs(angle) < LIMIT);
      }
    }
  });
});
