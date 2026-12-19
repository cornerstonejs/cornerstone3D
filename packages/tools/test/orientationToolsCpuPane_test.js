import * as cornerstone3D from '@cornerstonejs/core';
import * as csTools3d from '../src/index';
import * as testUtils from '../../../utils/test/testUtils';
import { startListenerCounts } from '../../../utils/test/listenerCounts';
import {
  createNextViewport,
  createSeries,
  renderAndWait,
  showVolume,
  waitFor,
} from '../../core/test/utils/planarSeriesBothModes';

const { utilities, eventTarget, setRenderBackend, Enums } = cornerstone3D;
const { OrientationMarkerTool, OrientationControllerTool, ToolGroupManager } =
  csTools3d;

const renderingEngineId = utilities.uuidv4();
const toolGroupId = 'orientationToolsCpuPane';

/** The slice of the test series that the viewport shows. */
const SLICE = 3;

/** Longer than the delay after which the controller is added. */
const TOOL_DELAY_MS = OrientationControllerTool.ADD_MARKER_DELAY_MS + 200;

/**
 * The side of the square in the bottom right corner of the canvas where the
 * two tools draw their marker, in CSS pixels.
 */
const CORNER = 100;

/**
 * For each tool, whether it shows its marker on a viewport, and the least
 * number of pixels of the corner in the colour of the face of the marker that
 * looks at the viewer of an axial view: the blue superior face of the cube
 * of the orientation marker, and the red top face of the controller.
 */
const TOOLS = [
  {
    Tool: OrientationMarkerTool,
    hasMarker: (tool, viewport) =>
      Boolean(tool.orientationMarkers[viewport.id]) &&
      viewport.getWidgets().some((widget) => widget.getEnabled?.()),
    color: 'blue',
    pixels: 400,
  },
  {
    Tool: OrientationControllerTool,
    hasMarker: (tool, viewport) => tool.hasOrientationMarker(viewport.id),
    color: 'red',
    pixels: 100,
  },
];

/** Resolves after a number of milliseconds. */
function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Records each request for a WebGL context that a canvas gets from now on,
 * with the stack of the caller, until `stop()`.
 */
function recordWebGLContextRequests() {
  const requests = [];
  const prototypes = [
    HTMLCanvasElement.prototype,
    globalThis.OffscreenCanvas?.prototype,
  ].filter(Boolean);
  const originals = prototypes.map(({ getContext }) => getContext);

  prototypes.forEach((prototype, index) => {
    prototype.getContext = function (type, ...args) {
      if (/webgl/i.test(String(type))) {
        requests.push(`${type}: ${new Error().stack}`);
      }

      return originals[index].call(this, type, ...args);
    };
  });

  return {
    requests,
    stop() {
      prototypes.forEach((prototype, index) => {
        prototype.getContext = originals[index];
      });
    },
  };
}

/**
 * The number of pixels of the bottom right corner of the canvas of the
 * viewport in a colour: blue, red or yellow.
 */
function cornerPixels(viewport, color) {
  const canvas = viewport.getCanvas();
  const scale = canvas.width / canvas.clientWidth;
  const side = Math.round(CORNER * scale);
  const { data } = canvas
    .getContext('2d')
    .getImageData(canvas.width - side, canvas.height - side, side, side);
  const tests = {
    blue: (r, g, b) => b > 150 && r < 80 && g < 80,
    red: (r, g, b) => r > 150 && g < 80 && b < 80,
  };
  let count = 0;

  for (let i = 0; i < data.length; i += 4) {
    if (tests[color](data[i], data[i + 1], data[i + 2])) {
      count += 1;
    }
  }

  return count;
}

/**
 * The counts of listeners that changed from `before` to `after`, as
 * `{ type: [before, after] }`.
 */
function growth(before, after) {
  return Object.fromEntries(
    Object.keys({ ...before, ...after })
      .filter((type) => (after[type] ?? 0) !== (before[type] ?? 0))
      .map((type) => [type, [before[type] ?? 0, after[type] ?? 0]])
  );
}

describe('The orientation tools on a viewport that draws on the CPU -- ', () => {
  let renderingEngine;
  let toolGroup;

  beforeEach(function () {
    renderingEngine = testUtils.setupTestEnvironment({
      renderBackend: 'cpu',
      renderingEngineId,
      toolGroupIds: [toolGroupId],
      tools: TOOLS.map(({ Tool }) => Tool),
    }).renderingEngine;
    toolGroup = ToolGroupManager.getToolGroup(toolGroupId);
  });

  afterEach(function () {
    testUtils.cleanupTestEnvironment({
      renderingEngineId,
      toolGroupIds: [toolGroupId],
    });
    cornerstone3D.displaySetRegistry.clear?.();
  });

  /** Makes a planar viewport of the tool group that shows the volume. */
  async function createVolumeViewport() {
    const series = await createSeries();
    const viewport = createNextViewport(renderingEngine, 'cpuPane');

    toolGroup.addViewport(viewport.id, renderingEngineId);
    await showVolume(viewport, series, SLICE);

    return viewport;
  }

  TOOLS.forEach(({ Tool, hasMarker, color }) => {
    it(`${Tool.toolName}: shows no marker and makes no WebGL context for it`, async function () {
      const viewport = await createVolumeViewport();
      const tool = toolGroup.getToolInstance(Tool.toolName);
      const contexts = recordWebGLContextRequests();

      try {
        toolGroup.setToolEnabled(Tool.toolName);
        await wait(TOOL_DELAY_MS);
        await renderAndWait(viewport);
      } finally {
        contexts.stop();
      }

      expect(viewport.getRenderPlan()[0].draw).toBe('canvas');
      expect(contexts.requests).toEqual([]);
      expect(renderingEngine._implementation.contextPool).toBeUndefined();
      expect(hasMarker(tool, viewport)).toBe(false);
      expect(cornerPixels(viewport, color)).toBe(0);
    });
  });

  TOOLS.forEach(({ Tool, hasMarker, color, pixels }) => {
    it(`${Tool.toolName}: shows the marker when the viewport draws with WebGL, and takes it off when it draws on the CPU again`, async function () {
      const viewport = await createVolumeViewport();
      const tool = toolGroup.getToolInstance(Tool.toolName);
      const counts = startListenerCounts(eventTarget);

      try {
        const eventTargetBefore = counts.onEventTarget();

        toolGroup.setToolEnabled(Tool.toolName);
        await wait(TOOL_DELAY_MS);

        const elementOnCpu = counts.onElement(viewport.element);

        expect(hasMarker(tool, viewport)).toBe(false);

        setRenderBackend('gpu');
        await waitFor(() => viewport.getRenderPlan()[0].draw === 'webgl');
        await waitFor(() => hasMarker(tool, viewport), TOOL_DELAY_MS + 4000);
        await renderAndWait(viewport);

        expect(cornerPixels(viewport, color)).toBeGreaterThan(pixels);

        setRenderBackend('cpu');
        await waitFor(() => viewport.getRenderPlan()[0].draw === 'canvas');
        await wait(TOOL_DELAY_MS);
        await renderAndWait(viewport);

        expect(hasMarker(tool, viewport)).toBe(false);
        expect(cornerPixels(viewport, color)).toBe(0);
        expect(
          growth(elementOnCpu, counts.onElement(viewport.element))
        ).toEqual({});

        toolGroup.setToolDisabled(Tool.toolName);

        // The context pool that the draw with WebGL made keeps its listeners
        // until the rendering engine goes.
        const added = Object.entries(
          growth(eventTargetBefore, counts.onEventTarget())
        ).filter(
          ([type, [before, after]]) =>
            after > before && type !== Enums.Events.WEBGL_AVAILABILITY_CHANGED
        );

        expect(added).toEqual([]);
      } finally {
        counts.stop();
      }
    });
  });

  it(`${OrientationMarkerTool.toolName}: shows no marker on an empty viewport, which waits for WebGL, and makes no WebGL context for it`, async function () {
    const viewport = createNextViewport(renderingEngine, 'cpuEmptyPane');
    const tool = toolGroup.getToolInstance(OrientationMarkerTool.toolName);

    toolGroup.addViewport(viewport.id, renderingEngineId);

    const contexts = recordWebGLContextRequests();

    try {
      toolGroup.setToolEnabled(OrientationMarkerTool.toolName);
      await renderAndWait(viewport);
    } finally {
      contexts.stop();
    }

    expect(viewport.getRenderPlan()).toEqual([]);
    expect(contexts.requests).toEqual([]);
    expect(renderingEngine._implementation.contextPool).toBeUndefined();
    expect(tool.orientationMarkers[viewport.id]).toBeUndefined();
    expect(viewport.getWidgets().length).toBe(0);
  });
});
