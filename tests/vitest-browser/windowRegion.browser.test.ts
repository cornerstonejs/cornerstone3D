import { afterEach, describe, expect, test } from 'vitest';
import {
  displaySetRegistry,
  Enums as Core,
  utilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import { WindowLevelRegionTool } from '@cornerstonejs/tools';
import {
  dispatchMouseDownOnElement,
  dispatchMouseMoveOnDocument,
  dispatchMouseUpOnDocument,
  mouseDrag,
  registerHeldImageStack,
  registerOrientedSeries,
  renderAndWait,
  setupTools,
  type OrientedSeries,
  type OrientedSeriesOptions,
  type ToolsContext,
} from './harness';

// The window of a region comes from the pixels under it: those of the slice
// that is on the pane, where the pane shows them, with their real colours.

const { ACQUISITION, AXIAL, CORONAL, SAGITTAL } = Core.OrientationAxis;
const WIDTH = 300;
const HEIGHT = 256;

type Point = [number, number];
type Value = OrientedSeriesOptions['value'];

let ctx: ToolsContext;
let undo: (() => void)[] = [];

afterEach(() => {
  ctx?.cleanup();
  ctx = undefined;
  undo.forEach((run) => run());
  undo = [];
});

async function open() {
  ctx = await setupTools({
    tools: [WindowLevelRegionTool],
    activeTool: WindowLevelRegionTool.toolName,
    viewport: { skipDisplaySets: true, width: WIDTH, height: HEIGHT },
  });

  return ctx.viewport as PlanarViewport;
}

/** The window of the pane as its width and centre. */
function windowOf(viewport: PlanarViewport) {
  const { voiRange } = viewport.getEffectiveDisplaySetAppearance() as {
    voiRange: Types.VOIRange;
  };

  return utilities.windowLevel.toWindowLevel(voiRange.lower, voiRange.upper);
}

const luminance = (value: number | number[]) =>
  Array.isArray(value)
    ? 0.2126 * value[0] + 0.7152 * value[1] + 0.0722 * value[2]
    : value;

/**
 * The window that the voxels under a rectangle of the canvas give. It walks
 * over the rectangle and asks only where a point of the canvas lies.
 */
function windowUnder(
  viewport: PlanarViewport,
  series: OrientedSeries,
  dimensions: Types.Point3,
  value: Value,
  [from, to]: Point[]
) {
  const under = new Map<string, number>();
  const steps = 160;

  for (let a = 0; a <= steps; a++) {
    for (let b = 0; b <= steps; b++) {
      const index = series
        .indexOf(
          viewport.canvasToWorld([
            from[0] + ((to[0] - from[0]) * a) / steps,
            from[1] + ((to[1] - from[1]) * b) / steps,
          ])
        )
        .map(Math.round) as Types.Point3;

      if (index.every((n, axis) => n >= 0 && n < dimensions[axis])) {
        under.set(String(index), luminance(value(...index)));
      }
    }
  }

  const values = [...under.values()];

  return {
    windowWidth: Math.max(...values) - Math.min(...values),
    windowCenter: values.reduce((sum, one) => sum + one, 0) / values.length,
  };
}

const DIMENSIONS: Types.Point3 = [48, 30, 20];
const SPACING: Types.Point3 = [1, 1.6, 2.2];
const grey: Value = (i, j, k) => 40 * i + 7 * j + 300 * k;
const colour: Value = (i, j, k) => [5 * i, 200 - 6 * j, 12 * k];
const ACQUIRED: Record<string, Partial<OrientedSeriesOptions>> = {
  axially: {},
  sagittally: { rowCosines: [0, 1, 0], columnCosines: [0, 0, -1] },
  'on a tilt': {
    columnCosines: [0, Math.cos(0.3), Math.sin(0.3)],
  },
};

/** What the user did to the pane before the region, and where it is drawn. */
const VIEWS: {
  name: string;
  state?: Record<string, unknown>;
  framing?: Record<string, unknown>;
  region: Point[];
  tolerance?: number;
}[] = [
  {
    name: 'as it opens',
    region: [
      [120, 90],
      [171, 122],
    ],
  },
  {
    name: 'dragged to the left and up',
    region: [
      [190, 150],
      [141, 118],
    ],
  },
  {
    name: 'panned and zoomed',
    framing: { zoom: 2.3, pan: [31, -22] },
    region: [
      [110, 100],
      [175, 160],
    ],
  },
  {
    name: 'flipped',
    state: { flipHorizontal: true },
    region: [
      [95, 80],
      [130, 131],
    ],
  },
  {
    name: 'turned by 90 degrees',
    state: { flipHorizontal: false, rotation: 90 },
    region: [
      [130, 90],
      [172, 141],
    ],
  },
  {
    // The walk can miss a pixel that only a corner of the region touches.
    name: 'turned by 30 degrees',
    state: { rotation: 30 },
    region: [
      [120, 90],
      [171, 122],
    ],
    tolerance: 45,
  },
];

async function show(
  options: Partial<OrientedSeriesOptions> & { value: Value },
  mount: Record<string, unknown>
) {
  const viewport = await open();
  const series = registerOrientedSeries({
    name: 'series',
    dimensions: DIMENSIONS,
    spacing: SPACING,
    origin: [-20, 30, 7],
    ...options,
  });

  undo.push(series.unregister);
  await viewport.setDisplaySets({ displaySetId: 'series', options: mount });

  if (mount.orientation !== ACQUISITION) {
    await viewport.ensureVolume();
  }

  await viewport.setImageIdIndex(4);
  await renderAndWait(ctx.element, viewport);

  return { viewport, series };
}

function expectWindow(
  viewport: PlanarViewport,
  expected: { windowWidth: number; windowCenter: number },
  name: string,
  tolerance = 0.01
) {
  const { windowWidth, windowCenter } = windowOf(viewport);

  expect(
    Math.abs(windowWidth - expected.windowWidth),
    `${name}: width ${windowWidth}, not ${expected.windowWidth}`
  ).toBeLessThanOrEqual(tolerance);
  expect(
    Math.abs(windowCenter - expected.windowCenter),
    `${name}: centre ${windowCenter}, not ${expected.windowCenter}`
  ).toBeLessThanOrEqual(tolerance);
}

describe.each([Core.RenderBackends.GPU, Core.RenderBackends.CPU])(
  'A region window on the %s',
  (renderBackend) => {
    async function expectRegions(
      options: Partial<OrientedSeriesOptions> & { value: Value },
      orientation: string,
      views = VIEWS
    ) {
      const { viewport, series } = await show(options, {
        renderBackend,
        orientation,
      });

      for (const { name, state, framing, region, tolerance } of views) {
        if (state) viewport.setViewState(state);
        if (framing) viewport.setViewFraming(framing);
        await renderAndWait(ctx.element, viewport);

        const expected = windowUnder(
          viewport,
          series,
          DIMENSIONS,
          options.value,
          region
        );

        mouseDrag(ctx.element, region[0], region[1], { steps: 4 });
        // Wider than the smallest window that the tool sets.
        expect(expected.windowWidth).toBeGreaterThan(10);
        expectWindow(viewport, expected, name, tolerance);
      }
    }

    test.each(
      Object.keys(ACQUIRED).flatMap((acquired) =>
        (acquired === 'on a tilt'
          ? [ACQUISITION]
          : [ACQUISITION, AXIAL, SAGITTAL, CORONAL]
        ).map((orientation) => ({ acquired, orientation }))
      )
    )(
      'reads the voxels under it: acquired $acquired, shown $orientation',
      async ({ acquired, orientation }) => {
        await expectRegions(
          { ...ACQUIRED[acquired], value: grey },
          orientation
        );
      }
    );

    test.each([
      { components: 3, orientation: ACQUISITION },
      { components: 3, orientation: AXIAL },
      { components: 3, orientation: SAGITTAL },
      { components: 3, orientation: CORONAL },
      { components: 4, orientation: ACQUISITION },
    ])(
      'reads the colours under it: $components values per pixel, shown $orientation',
      async ({ components, orientation }) => {
        await expectRegions(
          {
            components,
            value: colour,
            window: () => ({ center: 128, width: 256 }),
          },
          orientation,
          // The last rows of the image too: a wrong step reads past its end.
          [
            ...VIEWS.slice(0, 1),
            {
              name: 'low',
              region: [
                [90, 150],
                [200, 215],
              ],
            },
          ]
        );
      }
    );

    test('reads only the part of it that lies on the image', async () => {
      const { viewport, series } = await show(
        { value: grey },
        { renderBackend, orientation: ACQUISITION }
      );
      const [left, top] = viewport.worldToCanvas(series.worldOf([0, 0, 4]));
      const region: Point[] = [
        [Math.round(left) - 25, Math.round(top) - 20],
        [Math.round(left) + 41, Math.round(top) + 33],
      ];
      const expected = windowUnder(viewport, series, DIMENSIONS, grey, region);

      mouseDrag(ctx.element, region[0], region[1], { steps: 4 });

      expectWindow(viewport, expected, 'over the corner');
    });

    test('does nothing for a region beside the image', async () => {
      const { viewport, series } = await show(
        { value: grey },
        { renderBackend, orientation: ACQUISITION }
      );
      const [left] = viewport.worldToCanvas(series.worldOf([0, 0, 4]));
      const events: unknown[] = [];

      expect(left).toBeGreaterThan(20);
      ctx.element.addEventListener(
        Core.Events.DISPLAY_SET_APPEARANCE_CHANGED,
        (event) => events.push(event)
      );

      const before = windowOf(viewport);

      mouseDrag(ctx.element, [2, 100], [16, 150], { steps: 4 });

      expect(windowOf(viewport)).toEqual(before);
      expect(viewport.getDisplaySetAppearance('series')).toEqual({});
      expect(events).toEqual([]);
    });

    test('leaves the window of a slice between the voxels', async () => {
      const { viewport } = await show(
        { value: grey },
        { renderBackend, orientation: AXIAL }
      );

      viewport.setViewState({
        orientation: {
          viewPlaneNormal: [0, 0.6, -0.8],
          viewUp: [0, -0.8, -0.6],
        },
      });
      await renderAndWait(ctx.element, viewport);

      const before = windowOf(viewport);

      mouseDrag(ctx.element, [120, 90], [171, 122], { steps: 4 });

      expect(windowOf(viewport)).toEqual(before);
    });

    /** Values of 1000 per image, and 10 per column. */
    async function showStack() {
      const viewport = await open();
      const stack = registerHeldImageStack({
        name: 'held',
        size: 64,
        pixelType: Int16Array,
        value: (slice, column) => 1000 * slice + 10 * column,
      });

      undo.push(stack.unregister);
      displaySetRegistry.add('held', { imageIds: stack.imageIds });
      await viewport.setDisplaySets({
        displaySetId: 'held',
        options: { renderBackend, orientation: ACQUISITION },
      });
      await viewport.setImageIdIndex(2);
      await renderAndWait(ctx.element, viewport);

      return { viewport, stack };
    }

    const REGION: Point[] = [
      [120, 100],
      [160, 140],
    ];

    /** The window of the region on an image: 11 columns of 4 pixels each. */
    function expectWindowOfImage(viewport: PlanarViewport, slice: number) {
      const [first, last] = REGION.map(([x]) =>
        Math.round(viewport.canvasToWorld([x, 128])[0])
      );

      expectWindow(
        viewport,
        {
          windowWidth: 10 * (last - first),
          windowCenter: 1000 * slice + 5 * (last + first),
        },
        `image ${slice}`
      );
    }

    test('reads the image on display while the next one loads', async () => {
      const { viewport, stack } = await showStack();

      stack.hold(3);
      const scrolled = viewport.setImageIdIndex(3);

      expect(viewport.getCurrentImageIdIndex()).toBe(3);
      expect(viewport.getCurrentImageId()).toBe(stack.imageIds[2]);
      mouseDrag(ctx.element, REGION[0], REGION[1], { steps: 4 });
      expectWindowOfImage(viewport, 2);

      stack.release(3);
      await scrolled;
      await expect
        .poll(() => viewport.getCurrentImageId())
        .toBe(stack.imageIds[3]);
      mouseDrag(ctx.element, REGION[0], REGION[1], { steps: 4 });
      expectWindowOfImage(viewport, 3);
    });

    test('reads the image on display after the next one failed', async () => {
      const { viewport, stack } = await showStack();

      stack.hold(3);
      const scrolled = Promise.resolve(viewport.setImageIdIndex(3)).catch(
        () => undefined
      );

      stack.fail(3);
      await scrolled;
      await expect
        .poll(() => viewport.viewportStatus)
        .toBe(Core.ViewportStatus.LOAD_FAILED);
      mouseDrag(ctx.element, REGION[0], REGION[1], { steps: 4 });
      expectWindowOfImage(viewport, 2);
    });

    test.each([
      { arrives: false, slice: 2, name: 'has not arrived' },
      { arrives: true, slice: 3, name: 'arrived' },
    ])(
      'reads the image on display when a key scrolls meanwhile and the image $name',
      async ({ arrives, slice }) => {
        const { viewport, stack } = await showStack();
        const { element } = ctx;

        stack.hold(3);
        dispatchMouseDownOnElement(element, REGION[0], 1);
        dispatchMouseMoveOnDocument(element, [140, 120], 1);

        const scrolled = viewport.setImageIdIndex(3);

        if (arrives) {
          stack.release(3);
          await scrolled;
          await expect
            .poll(() => viewport.getCurrentImageId())
            .toBe(stack.imageIds[3]);
        }

        dispatchMouseMoveOnDocument(element, REGION[1], 1);
        dispatchMouseUpOnDocument(element, REGION[1]);
        expectWindowOfImage(viewport, slice);
      }
    );
  }
);
