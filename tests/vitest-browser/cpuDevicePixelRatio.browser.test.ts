// The CPU render paths of a planar viewport at a device pixel ratio of 2. The
// CPU canvas has twice as many pixels as its CSS size, and every tool works
// in CSS pixels: a Probe click on the drawn picture must read the point drawn
// under the pointer, and a Pan drag must move the picture as far as the
// pointer moves. The test finds the picture in the pixels of the canvas, not
// through the transforms it checks. It sets the ratio itself, so it checks
// ratio 2 whatever the ratio of the browser of the run.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Enums, type PlanarViewport, type Types } from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';
import {
  mouseClick,
  mouseDrag,
  recordEvents,
  setupTools,
  waitForAnnotationRendered,
  type HarnessRenderMode,
  type ToolsContext,
} from './harness';

const { PanTool, ProbeTool, annotation } = cornerstoneTools;
const { MouseBindings } = cornerstoneTools.Enums;
const { Events } = Enums;

const DEVICE_PIXEL_RATIO = 2;
const PANE_SIZE = 300;
// Sixteen rows of 64 columns fit the width of a square pane, so the bar of
// the stack (columns 20 to 24) is a short segment whose centre can be found
// in both directions. The centres of the pixels are at whole millimetres, so
// the centre of the bar is at world [22, 7.5].
const STACK = { rows: 16, columns: 64, barStart: 20, barWidth: 5 };
const BAR_CENTRE: Types.Point3 = [22, 7.5, 0];

let active: ToolsContext | null = null;
let devicePixelRatio: PropertyDescriptor | undefined;

beforeEach(() => {
  devicePixelRatio = Object.getOwnPropertyDescriptor(
    window,
    'devicePixelRatio'
  );
  Object.defineProperty(window, 'devicePixelRatio', {
    configurable: true,
    get: () => DEVICE_PIXEL_RATIO,
  });
});

afterEach(() => {
  const ctx = active;

  active = null;
  ctx?.cleanup();

  if (devicePixelRatio) {
    Object.defineProperty(window, 'devicePixelRatio', devicePixelRatio);
  } else {
    delete (window as { devicePixelRatio?: number }).devicePixelRatio;
  }
});

/**
 * The centre, in CSS pixels, of the bright pixels of the canvas that the
 * viewport draws on: the drawn bar, found without the transforms.
 */
function drawnBarCentre(viewport: PlanarViewport): Types.Point2 {
  const canvas = viewport.getCanvas();
  const { width, height } = canvas;
  const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
  const cssPerPixel = canvas.getBoundingClientRect().width / width;
  let count = 0;
  let sumX = 0;
  let sumY = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4] >= 200) {
        count++;
        sumX += x + 0.5;
        sumY += y + 0.5;
      }
    }
  }

  expect(count).toBeGreaterThan(0);

  return [(sumX / count) * cssPerPixel, (sumY / count) * cssPerPixel];
}

function expectPointsClose(
  actual: number[],
  expected: number[],
  tolerance: number
) {
  expect(Math.abs(actual[0] - expected[0])).toBeLessThan(tolerance);
  expect(Math.abs(actual[1] - expected[1])).toBeLessThan(tolerance);
}

function activate(ctx: ToolsContext, toolName: string) {
  const { toolGroup } = ctx;

  [PanTool.toolName, ProbeTool.toolName].forEach((name) =>
    toolGroup.setToolDisabled(name)
  );
  toolGroup.setToolActive(toolName, {
    bindings: [{ mouseButton: MouseBindings.Primary }],
  });
}

const CPU_RENDER_MODES: HarnessRenderMode[] = ['canvasFrame', 'canvasCpuSlice'];

describe.each(CPU_RENDER_MODES)(
  'the %s render path at a device pixel ratio of 2',
  (renderMode) => {
    test('a Probe click and a Pan drag land where the picture is drawn', async () => {
      const ctx = await setupTools({
        tools: [PanTool, ProbeTool],
        viewport: {
          renderMode,
          width: PANE_SIZE,
          height: PANE_SIZE,
          stack: STACK,
        },
      });

      active = ctx;

      const { viewport, element } = ctx;
      const canvas = viewport.getCanvas();

      expect(viewport.getRenderPlan()[0]).toMatchObject({ backend: 'cpu' });
      expect([canvas.width, canvas.height]).toEqual([
        PANE_SIZE * DEVICE_PIXEL_RATIO,
        PANE_SIZE * DEVICE_PIXEL_RATIO,
      ]);

      const drawn = drawnBarCentre(viewport);

      expectPointsClose(viewport.worldToCanvas(BAR_CENTRE), drawn, 1);

      // A Probe click on the drawn bar reads the bar.
      activate(ctx, ProbeTool.toolName);

      const probed = waitForAnnotationRendered(element);

      mouseClick(element, drawn);
      await probed;

      const probes = annotation.state.getAnnotations({
        toolName: ProbeTool.toolName,
      });

      expect(probes.length).toBe(1);

      const [probe] = probes;
      const [probePoint] = probe.data.handles.points;
      const [stats] = Object.values(probe.data.cachedStats);

      expectPointsClose(probePoint, BAR_CENTRE, 0.5);
      expect(stats.value).toBe(255);
      annotation.state.removeAllAnnotations();

      // A Pan drag of 40 by 25 CSS pixels moves the drawn bar as far.
      activate(ctx, PanTool.toolName);

      const rendered = recordEvents(element, [Events.IMAGE_RENDERED]);
      const from: Types.Point2 = [PANE_SIZE / 2, PANE_SIZE / 2];

      mouseDrag(element, from, [from[0] + 40, from[1] + 25]);
      await rendered.waitFor(Events.IMAGE_RENDERED);
      rendered.stop();

      const panned = drawnBarCentre(viewport);

      expectPointsClose(
        [panned[0] - drawn[0], panned[1] - drawn[1]],
        [40, 25],
        1
      );
      expectPointsClose(viewport.worldToCanvas(BAR_CENTRE), panned, 1);
    });
  }
);
