import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  Enums as Core,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  annotation,
  cancelActiveManipulations,
  LivewireContourTool,
} from '@cornerstonejs/tools';
import {
  dispatchMouseDownOnElement,
  dispatchMouseMoveOnDocument,
  dispatchMouseUpOnDocument,
  mouseClick,
  mouseMove,
  registerOrientedSeries,
  renderAndWait,
  setupTools,
  type OrientedSeriesOptions,
  type ToolsContext,
  waitForAnnotationRendered,
} from './harness';
import { wait } from './harness/wait';

// The livewire line, drawn and edited with the mouse: it lies on the edges
// that the pane shows, in every plane, and on its handles after every edit.

const { ACQUISITION, AXIAL, CORONAL, SAGITTAL } = Core.OrientationAxis;
const PANE = 256;

type Point = [number, number];
type Contour = {
  data: {
    contour: { polyline: Types.Point3[]; closed: boolean };
    handles: { points: Types.Point3[] };
    cachedStats: Record<string, { area: number }>;
  };
  invalidated: boolean;
};

let ctx: ToolsContext;
let undo: (() => void)[] = [];

afterEach(() => {
  undo.splice(0).forEach((run) => run());
  ctx?.cleanup();
  ctx = undefined;
});

const frame = () => new Promise(requestAnimationFrame);
const contourOf = () =>
  annotation.state.getAnnotations({
    toolName: LivewireContourTool.toolName,
  })[0] as unknown as Contour;

/** A bright ball in a series, off the middle so that a mirror image shows. */
const DIMENSIONS: Types.Point3 = [48, 40, 24];
const SPACING: Types.Point3 = [1, 1, 2];
const CENTRE: Types.Point3 = [22, 17, 10];
const RADIUS = 11;

async function openBall(
  options: Partial<OrientedSeriesOptions>,
  mount: Record<string, unknown>
) {
  ctx = await setupTools({
    tools: [LivewireContourTool],
    activeTool: LivewireContourTool.toolName,
    viewport: { skipDisplaySets: true, width: PANE, height: PANE },
  });

  const viewport = ctx.viewport as PlanarViewport;
  const series = registerOrientedSeries({
    name: 'ball',
    dimensions: DIMENSIONS,
    spacing: SPACING,
    window: () => ({ center: 500, width: 1000 }),
    value: (...index) =>
      Math.hypot(...index.map((n, a) => (n - CENTRE[a]) * SPACING[a])) <= RADIUS
        ? 1000
        : 0,
    ...options,
  });

  undo.push(series.unregister);
  await viewport.setDisplaySets({ displaySetId: 'ball', options: mount });

  const centre = series.worldOf(CENTRE);

  if (mount.orientation === ACQUISITION) {
    await viewport.setImageIdIndex(CENTRE[2]);
  } else {
    await viewport.ensureVolume();
    viewport.setViewState({
      slice: { kind: 'volumePoint', sliceWorldPoint: centre },
    });
  }
  await renderAndWait(ctx.element, viewport);

  /** The canvas point at an angle on a circle around the ball, in mm. */
  const around = (degrees: number, radius = RADIUS): Point => {
    const [x, y] = viewport.worldToCanvas(centre);
    const [from, to] = [0, 1].map((n) => viewport.canvasToWorld([n, 0]));
    const pixel = Math.hypot(...from.map((value, axis) => value - to[axis]));
    const angle = (degrees * Math.PI) / 180;

    return [
      x + (radius / pixel) * Math.cos(angle),
      y + (radius / pixel) * Math.sin(angle),
    ];
  };

  return { viewport, centre, around };
}

/** Clicks around the ball and on the first point again, which closes it. */
async function drawAround(around: (degrees: number) => Point) {
  for (const degrees of [0, 90, 180, 270, 0]) {
    mouseMove(ctx.element, around(degrees));
    mouseClick(ctx.element, around(degrees));
    // The next click must not make a double click.
    await wait(420);
  }

  const contour = contourOf();

  expect(contour.data.contour.closed).toBe(true);

  return contour;
}

const SAGITTALLY = {
  rowCosines: [0, 1, 0] as Types.Point3,
  columnCosines: [0, 0, -1] as Types.Point3,
};

describe('A livewire contour follows the edge that the pane shows', () => {
  test.each([
    { acquired: 'axially', orientation: SAGITTAL, options: {} },
    { acquired: 'axially', orientation: CORONAL, options: {} },
    { acquired: 'sagittally', orientation: AXIAL, options: SAGITTALLY },
    // The slice had too few pixels here, and the search never ended.
    { acquired: 'sagittally', orientation: SAGITTAL, options: SAGITTALLY },
    { acquired: 'sagittally', orientation: CORONAL, options: SAGITTALLY },
    { acquired: 'axially', orientation: AXIAL, options: {}, rotation: 90 },
    {
      acquired: 'axially',
      orientation: ACQUISITION,
      options: {},
      rotation: 30,
    },
  ])(
    'acquired $acquired, shown $orientation, rotation $rotation',
    async ({ orientation, options, rotation }) => {
      const { viewport, centre, around } = await openBall(options, {
        orientation,
      });

      if (rotation) {
        viewport.setViewState({ rotation });
        await renderAndWait(ctx.element, viewport);
      }

      const { polyline } = (await drawAround(around)).data.contour;
      const distances = polyline.map((point) =>
        Math.abs(
          Math.hypot(...point.map((value, a) => value - centre[a])) - RADIUS
        )
      );

      // More points than the corners alone: straight lines cut inside.
      expect(polyline.length).toBeGreaterThan(20);
      expect(
        distances.reduce((sum, one) => sum + one, 0) / distances.length
      ).toBeLessThan(1);
      expect(Math.max(...distances)).toBeLessThan(2.3);
    }
  );
});

test.each([1, 3])(
  'A livewire contour follows an image of %d values per pixel that states no window',
  async (components) => {
    const { centre, around } = await openBall(
      {
        components,
        window: undefined,
        value: (...index) => {
          const isBall =
            Math.hypot(...index.map((n, a) => (n - CENTRE[a]) * SPACING[a])) <=
            RADIUS;

          return Array(components).fill(isBall ? 220 : 20);
        },
      },
      { orientation: ACQUISITION }
    );
    const { polyline } = (await drawAround(around)).data.contour;

    expect(polyline.length).toBeGreaterThan(20);
    polyline.forEach((point) =>
      expect(
        Math.abs(
          Math.hypot(...point.map((value, a) => value - centre[a])) - RADIUS
        )
      ).toBeLessThan(2.3)
    );
  }
);

describe('An edit of a livewire contour', () => {
  /** How far the handle lies from the line, in canvas pixels. */
  const gap = (viewport: PlanarViewport, { data }: Contour, handle: number) => {
    const [x, y] = viewport.worldToCanvas(data.handles.points[handle]);

    return Math.min(
      ...data.contour.polyline.map((point) => {
        const [u, v] = viewport.worldToCanvas(point);

        return Math.hypot(u - x, v - y);
      })
    );
  };

  /** Presses on a handle and moves it, the last time in the frame of now. */
  async function dragHandle(
    viewport: PlanarViewport,
    contour: Contour,
    afterFirstMove: () => Promise<unknown> = async () => {
      await frame();
      await frame();
    }
  ) {
    const at = viewport
      .worldToCanvas(contour.data.handles.points[1])
      .map(Math.round) as Point;
    const to = (step: number): Point => [at[0] + step, at[1] + 2 * step];

    mouseMove(ctx.element, at);
    dispatchMouseDownOnElement(ctx.element, at, 1);
    dispatchMouseMoveOnDocument(ctx.element, to(5), 1);
    await afterFirstMove();
    dispatchMouseMoveOnDocument(ctx.element, to(20), 1);

    return to(20);
  }

  async function openContour() {
    const { viewport, around } = await openBall(
      {},
      { orientation: ACQUISITION }
    );
    const contour = await drawAround(around);

    expect(gap(viewport, contour, 1)).toBeLessThan(1);

    return { viewport, contour };
  }

  test('ends with the line of the last move', async () => {
    const { viewport, contour } = await openContour();
    const before = structuredClone(contour.data.contour.polyline);

    dispatchMouseUpOnDocument(ctx.element, await dragHandle(viewport, contour));

    expect(gap(viewport, contour, 1)).toBeLessThan(1);
    expect(contour.data.contour.polyline).not.toEqual(before);
    await wait(250);
    expect(gap(viewport, contour, 1)).toBeLessThan(1);

    // The area is the one of that line.
    const { polyline } = contour.data.contour;
    const area = Math.abs(
      polyline.reduce((sum, [x, y], i) => {
        const [nextX, nextY] = polyline[(i + 1) % polyline.length];

        return sum + (x * nextY - nextX * y) / 2;
      }, 0)
    );

    expect(Object.values(contour.data.cachedStats)[0].area).toBeCloseTo(
      area,
      1
    );
  });

  test('that is cancelled keeps the line on its handle', async () => {
    const { viewport, contour } = await openContour();

    await dragHandle(viewport, contour);
    cancelActiveManipulations(ctx.element);

    expect(gap(viewport, contour, 1)).toBeLessThan(1);
  });

  test('leaves nothing behind for a pane that closes right after it', async () => {
    const { viewport, contour } = await openContour();

    // The first statistics of a contour come at once and hold up no later ones.
    await expect
      .poll(() => Object.values(contour.data.cachedStats)[0]?.area)
      .toBeGreaterThan(0);

    const errors: string[] = [];
    const listen = (event: ErrorEvent) => {
      errors.push(event.message);
      event.preventDefault();
    };

    window.addEventListener('error', listen);
    undo.push(() => window.removeEventListener('error', listen));
    // The statistics run once in 100 ms of this clock. It stands still, so those
    // of the last edit wait, however late the frames come.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    undo.push(() => vi.useRealTimers());
    vi.advanceTimersByTime(250);

    // A first edit runs the statistics, so that the next one has to wait.
    const end = await dragHandle(viewport, contour, async () => {
      expect(contour.invalidated).toBe(true);
      await expect.poll(() => contour.invalidated).toBe(false);
    });

    dispatchMouseUpOnDocument(ctx.element, end);
    // The draw of the last edit asks for them.
    await waitForAnnotationRendered(ctx.element);
    expect(contour.invalidated).toBe(true);
    ctx.renderingEngine.disableElement(ctx.viewportId);
    vi.advanceTimersByTime(250);
    vi.useRealTimers();
    await wait(250);

    expect(errors).toEqual([]);
    // A pane that opens later still has to measure it.
    expect(contour.invalidated).toBe(true);
  });
});
