import { afterEach, describe, expect, test } from 'vitest';
import {
  Enums as Core,
  imageLoader,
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
 * What a pane shows of a mask, what the pointer finds and what a stroke changes
 * are the same mask image, or none, with WebGL and on the CPU. Each mask image
 * has a colour of its own, which is read from the screen, and every voxel of
 * every mask image is compared around a stroke with the mouse. The whole table
 * of cases is in `packages/tools/test/shownMask.jest.js`, on the CPU.
 */
const { ACQUISITION, AXIAL } = Core.OrientationAxis;
const { getSegmentIndexAtWorldPoint, setBrushSizeForToolGroup } =
  utilities.segmentation;
const history = coreUtilities.HistoryMemo.DefaultHistoryMemo;
const FIELD = { size: 64, spacing: 4 };
const EVEN = [0, 5, 10, 15, 20, 25, 30, 35];
const GAP = [0, 5, 10, 25, 30, 35];
/** Each step is almost the mean one, and the differences add up. */
const DRIFT = [
  0, 2.5, 5, 7.5, 10, 12.5, 15, 17.5, 20.9, 24.3, 27.7, 31.1, 34.5, 37.9, 41.3,
];
const DRAWN = 200;
const LABEL = [30, -20] as const;
const BLANK = [-60, 40] as const;

type Scene = {
  places: number[];
  ctPlaces?: number[];
  times?: number;
  /** The images with a mask image, by their slice and time point. */
  isCovered?: (slice: number, time: number) => boolean;
  sets: ('ct' | 'pt')[];
  isVolume: boolean;
  /** How far the plane is turned, in degrees. */
  turn?: number;
  /** The slices and the time points to go to, and the mask that belongs there,
   * as the slice and the time point of its image. */
  steps: { z: number; time?: number; mask: [number, number] | null }[];
};

const SCENES: Record<string, Scene> = {
  'a series whose steps drift over a CT': {
    places: DRIFT,
    ctPlaces: Array.from({ length: 14 }, (_, k) => 3 * k),
    sets: ['ct', 'pt'],
    isVolume: false,
    // At 24 mm the image of 24.3 mm shows, and not that of an even step.
    steps: [
      { z: 6, mask: [2, 1] },
      { z: 24, mask: [9, 1] },
      { z: 36, mask: [12, 1] },
    ],
  },
  'a stack with a mask on two of its images': {
    places: EVEN,
    isCovered: (slice) => slice === 1 || slice === 6,
    sets: ['pt'],
    isVolume: false,
    steps: [
      { z: 5, mask: [1, 1] },
      { z: 15, mask: null },
      { z: 30, mask: [6, 1] },
    ],
  },
  'a reconstruction with a mask on every second slice': {
    places: EVEN,
    isCovered: (slice) => slice % 2 === 0,
    sets: ['pt'],
    isVolume: true,
    steps: [
      { z: 10, mask: [2, 1] },
      { z: 15, mask: null },
    ],
  },
  'a CT, as the time point goes to one without a mask and back': {
    places: EVEN,
    times: 3,
    isCovered: (_slice, time) => time !== 1,
    sets: ['ct'],
    isVolume: false,
    steps: [
      { z: 5, time: 1, mask: null },
      { z: 5, time: 2, mask: [1, 2] },
      { z: 5, time: 3, mask: [1, 3] },
      { z: 5, time: 1, mask: null },
      { z: 5, time: 2, mask: [1, 2] },
    ],
  },
  'a turned reconstruction of an uneven 4D series': {
    places: GAP,
    times: 3,
    sets: ['pt'],
    isVolume: true,
    turn: 0.2,
    // A reconstruction shows evenly spaced slices, here each 7 mm.
    steps: [
      { z: 7, time: 2, mask: [1, 2] },
      { z: 28, time: 3, mask: [4, 3] },
    ],
  },
};

let close = () => {};

afterEach(() => {
  close();
  history.clear();
});

const colorOf = (m: number): Types.RGB => [
  (m % 5) * 60,
  (Math.floor(m / 5) % 5) * 60,
  255 - 60 * Math.floor(m / 25),
];

async function open(scene: Scene, renderBackend: 'cpu' | 'gpu') {
  const { places, ctPlaces = EVEN, times = 1, sets, isVolume } = scene;
  const orientation = isVolume ? AXIAL : ACQUISITION;
  const { viewport, element, cleanup } = await setupTools({
    tools: [BrushTool],
    viewport: { skipDisplaySets: true, width: 256, height: 256, orientation },
  });

  close = () => {
    cleanup();
    removePlacedSeries();
    close = () => {};
  };

  const images = Array.from({ length: times }, (_, t) =>
    places.map((place, slice) => ({ place, slice, time: t + 1 }))
  ).flat();

  registerPlacedSeries('ct', { ...FIELD, places: ctPlaces, value: () => 0 });

  const { imageIds } = registerPlacedSeries('pt', {
    ...FIELD,
    places: images.map(({ place }) => place),
    thickness: places === DRIFT ? 3 : 5,
    phases: times > 1 ? images.map(({ time }) => time) : [],
    volumeId:
      times > 1 ? 'cornerstoneStreamingDynamicImageVolume:pt' : undefined,
    modality: 'PT',
    value: () => 0,
  });

  await viewport.setDisplaySets(
    ...sets.map((displaySetId) => ({
      displaySetId,
      options: { renderBackend, orientation },
    }))
  );
  await Promise.all(imageIds.map((id) => imageLoader.loadAndCacheImage(id)));

  const covered = images.filter(
    ({ slice, time }) => scene.isCovered?.(slice, time) ?? true
  );
  const sources = covered.map((image) => imageIds[images.indexOf(image)]);
  const masks = imageLoader.createAndCacheDerivedLabelmapImages(sources);

  // A label of 5 by 5 pixels around `LABEL`, with the number of its image.
  masks.forEach(({ voxelManager }, m) => {
    for (let y = 24; y <= 28; y++) {
      for (let x = 37; x <= 41; x++) {
        voxelManager.setAtIJK(x, y, 0, m + 1);
      }
    }
  });
  segmentation.addSegmentations([
    {
      segmentationId: 'mask',
      segments: Object.fromEntries([
        ...masks.map((_, m) => [m + 1, { color: colorOf(m) }]),
        [DRAWN, { color: [255, 255, 255] }],
      ]),
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: masks.map(({ imageId }) => imageId),
          referencedImageIds: sources,
        },
      },
    },
  ]);
  segmentation
    .get('mask')
    .display.forViewport(viewport)
    .setRepresentation('Labelmap');
  context.forViewport(viewport).configure({ activeSegmentationId: 'mask' });
  context.forViewport(viewport).setDefaultStyle('Labelmap', {
    renderFill: true,
    renderOutline: false,
    fillAlpha: 1,
    smoothEdges: false,
  });
  segmentation.segmentIndex.setActiveSegmentIndex('mask', DRAWN);

  const group = ToolGroupManager.getToolGroupForViewport(viewport.id);

  group.addToolInstance('paint', BrushTool.toolName, {
    activeStrategy: 'FILL_INSIDE_CIRCLE',
  });
  group.setToolActive('paint', {
    bindings: [{ mouseButton: Enums.MouseBindings.Primary }],
  });
  setBrushSizeForToolGroup(group.id, 14);
  await renderAndWait(element, viewport);

  return { viewport, element, covered, masks, ctPlaces };
}

describe.each(['cpu', 'gpu'] as const)('on the %s', (backend) => {
  test.each(Object.entries(SCENES))(
    '%s shows, finds and changes one mask image',
    async (_name, scene) => {
      const { viewport, element, covered, masks, ctPlaces } = await open(
        scene,
        backend
      );
      const angle = ((scene.turn ?? 0) * Math.PI) / 180;
      const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
      const read = () =>
        masks.map(({ voxelManager }) =>
          Array.from(voxelManager.getScalarData() as ArrayLike<number>)
        );
      /** The mask image that has a colour on the screen. */
      const colorAt = async ([x, y]: readonly [number, number], z: number) => {
        const pixel = await readScreen(element);
        const [canvasX, canvasY] = viewport.worldToCanvas([x, y, z]);
        const rgb = pixel(canvasX, canvasY);
        const isNear = (color: readonly number[]) =>
          color.every((value, i) => Math.abs(value - rgb[i]) < 12);

        if (isNear([0, 0, 0])) {
          return null;
        }

        return isNear([255, 255, 255])
          ? 'drawn'
          : masks.findIndex((_, m) => isNear(colorOf(m)));
      };

      for (const { z, time = 1, mask } of scene.steps) {
        if ((scene.times ?? 1) > 1) {
          viewport.setViewState({ dimensionGroupNumber: time });
        }
        if (viewport.getCurrentMode() === 'stack') {
          const list = scene.sets[0] === 'ct' ? ctPlaces : scene.places;

          await viewport.setImageIdIndex(list.indexOf(z));
        } else {
          viewport.setViewState({
            slice: { kind: 'volumePoint', sliceWorldPoint: [0, 0, z] },
            ...(angle && {
              orientation: {
                viewPlaneNormal: [0, -sin, -cos],
                viewUp: [0, -cos, sin],
              },
            }),
          });
        }
        await renderAndWait(element, viewport);

        const found = covered.findIndex(
          (image) => mask && image.slice === mask[0] && image.time === mask[1]
        );
        const want = found === -1 ? null : found;

        await expect.poll(() => colorAt(LABEL, z)).toBe(want);

        const segment = getSegmentIndexAtWorldPoint(
          'mask',
          viewport.canvasToWorld(viewport.worldToCanvas([...LABEL, z])),
          { viewport }
        );

        expect(segment || null).toBe(want === null ? null : want + 1);

        const before = read();
        const [x, y] = viewport.worldToCanvas([...BLANK, z]);

        mouseDrag(element, [x - 4, y], [x + 4, y], { steps: 2 });
        await wait(150);

        const written = read().flatMap((values, m) =>
          values.some((value, i) => value !== before[m][i]) ? [m] : []
        );

        expect(written).toEqual(want === null ? [] : [want]);
        await expect
          .poll(() => colorAt(BLANK, z))
          .toBe(want === null ? null : 'drawn');

        if (written.length) {
          expect(history.undo()).toBe(true);
          expect(read()).toEqual(before);
        }
      }
    }
  );
});
