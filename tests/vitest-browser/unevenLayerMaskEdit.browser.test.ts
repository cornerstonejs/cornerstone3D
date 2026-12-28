import { afterEach, describe, expect, test } from 'vitest';
import {
  Enums as Core,
  imageLoader,
  type PlanarViewport,
  type Types,
  utilities as coreUtilities,
} from '@cornerstonejs/core';
import {
  BrushTool,
  context,
  Enums,
  segmentation,
  ToolGroupManager,
  utilities,
} from '@cornerstonejs/tools';
import { renderAndWait, setupTools } from './harness';
import { mouseDrag } from './harness/tools';
import {
  registerPlacedSeries,
  removePlacedSeries,
} from './harness/placedSeries';
import { readScreen } from './harness/screenPixels';
import { wait } from './harness/wait';

/**
 * A mask of a PET that has no slices at 15 and 20 mm and lies 1.5 mm beside the
 * slices of the CT, picked and painted on a pane that shows both. What a tool
 * reads and writes is the mask image that the pane draws, and in the gap none.
 */
const { ACQUISITION, AXIAL } = Core.OrientationAxis;
const { getSegmentIndexAtWorldPoint, setBrushSizeForToolGroup } =
  utilities.segmentation;
const BESIDE = 1.5;
const FIELD = { size: 64, spacing: 4, thickness: 5 };
const PET = [0, 5, 10, 25, 30, 35];
const PHASES = [1, 2];
const LABEL: Types.Point3 = [30, -20, 0];
const RADIUS = 14;
const STRATEGIES = [
  'FILL_INSIDE_CIRCLE',
  'FILL_INSIDE_SPHERE',
  'ERASE_INSIDE_CIRCLE',
  'THRESHOLD_INSIDE_CIRCLE',
];
const history = coreUtilities.HistoryMemo.DefaultHistoryMemo;
let close = () => {};

afterEach(() => {
  close();
  history.clear();
});

async function open(
  options: { renderBackend: 'cpu' | 'gpu'; orientation: Core.OrientationAxis },
  phases = [1]
) {
  const { viewport, element, cleanup } = await setupTools({
    tools: [BrushTool],
    viewport: {
      skipDisplaySets: true,
      width: 256,
      height: 256,
      orientation: options.orientation,
    },
  });

  close = () => {
    cleanup();
    removePlacedSeries();
  };
  registerPlacedSeries('ct', {
    ...FIELD,
    places: [0, 5, 10, 15, 20, 25, 30, 35],
    value: () => 0,
  });

  const images = phases.flatMap((phase) =>
    PET.map((place) => ({ phase, place }))
  );
  const pet = registerPlacedSeries('pt', {
    ...FIELD,
    places: images.map(({ place }) => place + BESIDE),
    phases: phases.length > 1 ? images.map(({ phase }) => phase) : [],
    volumeId:
      phases.length > 1
        ? 'cornerstoneStreamingDynamicImageVolume:pt'
        : undefined,
    modality: 'PT',
    value: (index, column) => (column < 32 ? 50 : 100 * images[index].phase),
  });

  await viewport.setDisplaySets(
    { displaySetId: 'ct', options },
    { displaySetId: 'pt', options }
  );
  await Promise.all(
    pet.imageIds.map((id) => imageLoader.loadAndCacheImage(id))
  );

  const frames = imageLoader.createAndCacheDerivedLabelmapImages(pet.imageIds);

  // A label of 5 by 5 pixels around `LABEL`, on each image.
  for (const frame of frames) {
    for (let y = 24; y <= 28; y++) {
      for (let x = 37; x <= 41; x++) {
        frame.voxelManager.setAtIJK(x, y, 0, 1);
      }
    }
  }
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
    .display.forViewport(viewport)
    .setRepresentation('Labelmap');
  context.forViewport(viewport).configure({ activeSegmentationId: 'mask' });
  segmentation.segmentIndex.setActiveSegmentIndex('mask', 1);

  const group = ToolGroupManager.getToolGroupForViewport(viewport.id);

  for (const strategy of STRATEGIES) {
    group.addToolInstance(strategy, BrushTool.toolName, {
      activeStrategy: strategy,
      // The left half of each PET image is darker than that.
      ...(strategy.startsWith('THRESHOLD') && {
        threshold: { range: [90, 1000], isDynamic: false },
      }),
    });
  }
  setBrushSizeForToolGroup(group.id, RADIUS);
  await renderAndWait(element, viewport);

  /** The voxels of each mask image that a stroke at a point changes. */
  const stroke = async (strategy: string, point: Types.Point3) => {
    const read = () =>
      frames.map((frame) => Array.from(frame.voxelManager.getScalarData()));
    const before = read();
    const [x, y] = viewport.worldToCanvas(point);

    group.setToolActive(strategy, {
      bindings: [{ mouseButton: Enums.MouseBindings.Primary }],
    });
    mouseDrag(element, [x, y], [x + 1, y], { steps: 2 });
    await wait(150);
    group.setToolPassive(strategy);

    return read().flatMap((values, k) => {
      const changed = values.flatMap((value, i) =>
        value === before[k][i] ? [] : [i]
      );

      return changed.length
        ? [
            {
              ...images[k],
              count: changed.length,
              // The middle of the changed voxels, in mm.
              at: [
                (i: number) => i % 64,
                (i: number) => Math.floor(i / 64),
              ].map(
                (index) =>
                  (changed.reduce((sum, i) => sum + index(i), 0) /
                    changed.length -
                    31.5) *
                  4
              ),
            },
          ]
        : [];
    });
  };

  return { viewport, element, stroke };
}

async function goTo(viewport: PlanarViewport, z: number) {
  if (viewport.getCurrentMode() === 'stack') {
    await viewport.setImageIdIndex(z / 5);
  } else {
    viewport.setViewState({
      slice: { kind: 'volumePoint', sliceWorldPoint: [0, 0, z] },
    });
  }
  await renderAndWait(viewport.element, viewport);
}

const at = ([x, y]: Types.Point3, z: number): Types.Point3 => [x, y, z];

describe.each([
  ['cpu', 'acquired images', ACQUISITION],
  ['cpu', 'a reconstruction', AXIAL],
  ['gpu', 'acquired images', ACQUISITION],
  ['gpu', 'a reconstruction', AXIAL],
] as const)('on the %s over %s', (renderBackend, _name, orientation) => {
  test('a label is picked where the pane shows it', async () => {
    const { viewport } = await open({ renderBackend, orientation });
    const pick = (point: Types.Point3) =>
      getSegmentIndexAtWorldPoint('mask', point, { viewport });

    for (const [z, label] of [
      [5, 1],
      [15, undefined],
      [30, 1],
    ] as const) {
      await goTo(viewport, z);
      expect(pick(at(LABEL, z))).toBe(label);
      expect(pick(at([-60, 40, 0], z))).toBeFalsy();
    }
  });

  test('a stroke changes the mask image on display, under the brush, and an undo takes it back', async () => {
    const { viewport, stroke } = await open({ renderBackend, orientation });
    const area = (Math.PI * RADIUS ** 2) / 16;

    for (const z of [10, 25]) {
      await goTo(viewport, z);

      const [painted, ...others] = await stroke(
        'FILL_INSIDE_CIRCLE',
        at([-60, 40, 0], z)
      );

      expect(others).toEqual([]);
      expect(painted.place).toBe(z);
      expect(painted.count / area).toBeGreaterThan(0.8);
      expect(painted.count / area).toBeLessThan(1.3);
      expect(Math.hypot(painted.at[0] + 60, painted.at[1] - 40)).toBeLessThan(
        3
      );

      const [erased, ...more] = await stroke(
        'ERASE_INSIDE_CIRCLE',
        at(LABEL, z)
      );

      expect(more).toEqual([]);
      expect(erased).toMatchObject({ place: z, count: 25 });

      // The picture follows both.
      const pixel = await readScreen(viewport.element);
      const isGreen = (point: Types.Point3) => {
        const [red, green] = pixel(...viewport.worldToCanvas(at(point, z)));

        return green - red > 40;
      };

      expect(isGreen([-60, 40, 0])).toBe(true);
      expect(isGreen(LABEL)).toBe(false);
      expect(history.undo()).toBe(true);
      expect(history.undo()).toBe(true);
      expect(
        getSegmentIndexAtWorldPoint('mask', at(LABEL, z), { viewport })
      ).toBe(1);
      expect(
        getSegmentIndexAtWorldPoint('mask', at([-60, 40, 0], z), { viewport })
      ).toBeFalsy();
    }

    // The gap has no mask image to write to.
    await goTo(viewport, 20);
    expect(await stroke('FILL_INSIDE_CIRCLE', at([-60, 40, 0], 20))).toEqual(
      []
    );
  });

  test('a threshold brush reads the image of the mask, and a sphere stays on the frames that it reaches', async () => {
    const { viewport, stroke } = await open({ renderBackend, orientation });

    await goTo(viewport, 25);
    // The image is dark here, and bright on the other side.
    expect(
      await stroke('THRESHOLD_INSIDE_CIRCLE', at([-60, 40, 0], 25))
    ).toEqual([]);
    expect(
      await stroke('THRESHOLD_INSIDE_CIRCLE', at([60, 40, 0], 25))
    ).toMatchObject([{ place: 25 }]);

    const places = (
      await stroke('FILL_INSIDE_SPHERE', at([-60, -40, 0], 25))
    ).map(({ place }) => place);

    expect(places).toEqual(
      PET.filter((place) => Math.abs(place + BESIDE - 25) < RADIUS)
    );
  });

  test('a stroke on a 4D mask changes the time point on display', async () => {
    const { viewport, stroke } = await open(
      { renderBackend, orientation },
      PHASES
    );

    for (const phase of [2, 1]) {
      viewport.setViewState({ dimensionGroupNumber: phase });
      await goTo(viewport, 25);
      expect(
        await stroke('FILL_INSIDE_CIRCLE', at([-60, 40, 0], 25))
      ).toMatchObject([{ phase, place: 25 }]);
    }
  });
});
