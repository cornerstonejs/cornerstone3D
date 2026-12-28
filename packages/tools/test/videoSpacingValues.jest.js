import {
  FIRST,
  VIDEO,
  createVideoPane,
} from '../../core/test/utils/videoStandIn';
import CircleROITool from '../src/tools/annotation/CircleROITool';
import EllipticalROITool from '../src/tools/annotation/EllipticalROITool';
import LivewireContourTool from '../src/tools/annotation/LivewireContourTool';
import PlanarFreehandROITool from '../src/tools/annotation/PlanarFreehandROITool';
import ProbeTool from '../src/tools/annotation/ProbeTool';
import RectangleROITool from '../src/tools/annotation/RectangleROITool';
import SplineROITool from '../src/tools/annotation/SplineROITool';

/**
 * The values of a region on a video are those of the pixels under the shape,
 * whatever size the file gives a pixel, and its size is in millimetres.
 *
 * A world point of a video is a pixel, and not a point in millimetres. Each
 * shape is drawn on the screen, as a hand does it. The pixels that it has to
 * measure are those that the viewport draws inside it.
 */

const TARGET = 'videoId:test';

/** The size of a pixel in millimetres: along a row, and along a column. */
const SPACINGS = [
  [1, 1],
  [0.5, 0.5],
  [0.8, 0.8],
  [2, 2],
  [0.5, 1.25],
  [3, 0.2],
];

const VIEWS = {
  'at the fit': () => undefined,
  zoomed: (viewport) => viewport.setZoom(2.3, [150, 120]),
  turned: (viewport) => viewport.setViewState({ rotation: 90 }),
  'turned, zoomed and moved': (viewport) => {
    viewport.setViewState({ rotation: 270 });
    viewport.setZoom(1.7);
    viewport.setPan([13, -9]);
  },
};

/** The centre and the half sizes of each shape, in pixels of the screen. */
const CENTRE = [203.3, 148.6];
const [RX, RY] = [31.7, 22.3];

const at = (viewport, x, y) =>
  viewport.canvasToWorld([CENTRE[0] + x, CENTRE[1] + y]);

/** An outline without symmetry, so that a wrong row or column shows. */
const OUTLINE = [
  [-30.3, -20.7],
  [28.9, -11.2],
  [17.4, 24.6],
  [-9.8, 6.1],
];

const insideOutline = (x, y) =>
  OUTLINE.reduce((inside, [x1, y1], index) => {
    const [x2, y2] = OUTLINE[(index + 1) % OUTLINE.length];
    const crosses =
      y1 > y !== y2 > y && x < ((x2 - x1) * (y - y1)) / (y2 - y1) + x1;

    return crosses ? !inside : inside;
  }, false);

const outlineArea =
  Math.abs(
    OUTLINE.reduce((sum, [x1, y1], index) => {
      const [x2, y2] = OUTLINE[(index + 1) % OUTLINE.length];

      return sum + x1 * y2 - x2 * y1;
    }, 0)
  ) / 2;

const SHAPES = {
  ellipse: {
    Tool: EllipticalROITool,
    handles: (viewport) => [
      at(viewport, 0, RY),
      at(viewport, 0, -RY),
      at(viewport, -RX, 0),
      at(viewport, RX, 0),
    ],
    contains: (x, y) => (x / RX) ** 2 + (y / RY) ** 2 <= 1,
    area: Math.PI * RX * RY,
  },
  circle: {
    Tool: CircleROITool,
    handles: (viewport) => [at(viewport, 0, 0), at(viewport, 0, -RY)],
    contains: (x, y) => x ** 2 + y ** 2 <= RY ** 2,
    // The radius is a length up the screen, so an area is right only for
    // square pixels.
    area: Math.PI * RY * RY,
    squareOnly: true,
  },
  rectangle: {
    Tool: RectangleROITool,
    handles: (viewport) => [
      at(viewport, -RX, -RY),
      at(viewport, RX, -RY),
      at(viewport, -RX, RY),
      at(viewport, RX, RY),
    ],
    contains: (x, y) => Math.abs(x) <= RX && Math.abs(y) <= RY,
    area: 4 * RX * RY,
  },
  freehand: {
    Tool: PlanarFreehandROITool,
    polyline: (viewport) => OUTLINE.map(([x, y]) => at(viewport, x, y)),
    contains: insideOutline,
    area: outlineArea,
  },
};

let pane;
let viewport;

/** The colour of a pixel names its column and its row. */
const colorOf = (column, row) => [column, row, (column * 7 + row * 13) % 256];

/** The frame that every video shows. No test writes to it. */
const pixels = new Uint8ClampedArray(VIDEO.width * VIDEO.height * 4);

for (let row = 0; row < VIDEO.height; row++) {
  for (let column = 0; column < VIDEO.width; column++) {
    pixels.set(
      [...colorOf(column, row), 255],
      4 * (row * VIDEO.width + column)
    );
  }
}

function drawFrame() {
  jest
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementation(function () {
      return {
        canvas: this,
        drawImage: () => undefined,
        getImageData: () => ({ data: pixels }),
      };
    });
}

async function openVideo([sx, sy], view, place) {
  drawFrame();
  pane = createVideoPane({ metadata: { ...place, spacing: [sx, sy, 1] } });
  ({ viewport } = pane);
  await pane.setDisplaySets({ displaySetId: FIRST });
  VIEWS[view](viewport);
}

function closeVideo() {
  pane.close();
  jest.restoreAllMocks();
}

/**
 * The pixels that the viewport draws inside a shape on the screen. Only those
 * in a box around the shape can be, with a margin of three pixels.
 */
function pixelsUnder(contains) {
  const corners = [
    [-RX, -RX],
    [RX, -RX],
    [-RX, RX],
    [RX, RX],
  ].map(([x, y]) => at(viewport, x, y));
  const [columns, rows] = [0, 1].map((axis) => {
    const places = corners.map((corner) => corner[axis]);

    return [Math.min(...places) - 3, Math.max(...places) + 3].map(Math.round);
  });
  const under = [];

  for (let row = Math.max(0, rows[0]); row <= rows[1]; row++) {
    for (let column = Math.max(0, columns[0]); column <= columns[1]; column++) {
      const [x, y] = viewport.worldToCanvas([column, row, 0]);

      if (
        row < VIDEO.height &&
        column < VIDEO.width &&
        contains(x - CENTRE[0], y - CENTRE[1])
      ) {
        under.push([column, row]);
      }
    }
  }

  return under;
}

/** Measures a shape as its tool does when it draws it. */
function measure({ Tool, handles, polyline }) {
  const tool = new Tool();
  const annotation = {
    annotationUID: 'region',
    invalidated: false,
    metadata: { toolName: Tool.toolName, viewPlaneNormal: [0, 0, 1] },
    data: {
      handles: { points: handles?.(viewport) ?? [] },
      contour: { closed: true, polyline: polyline?.(viewport) },
      cachedStats: { [TARGET]: {} },
    },
  };

  tool.getTargetImageData = () => viewport.getImageData();
  tool.configuration.storePointData = true;
  tool.configuration.statsCalculator.statsInit({ storePointData: false });

  // The rectangle takes the viewport from the enabled element, the others take
  // it as the second argument.
  tool._calculateCachedStats(annotation, viewport, undefined, { viewport });

  return annotation.data.cachedStats[TARGET];
}

const key = ([column, row]) => row * VIDEO.width + column;
const sorted = (pixels) => pixels.map(key).sort((a, b) => a - b);

/** The width of a pixel of the video on the screen, at any rotation. */
const screenPixelsPerPixel = () => {
  const [x0, y0] = viewport.worldToCanvas([0, 0, 0]);
  const [x1, y1] = viewport.worldToCanvas([1, 0, 0]);

  return Math.hypot(x1 - x0, y1 - y0);
};

/** Expects the values of the pixels under a shape, and of no other pixel. */
function expectPixelsUnder(shape) {
  const under = pixelsUnder(shape.contains);
  const { pointsInShape, mean, min, max } = measure(shape);

  expect(under.length).toBeGreaterThan(50);
  expect(sorted(pointsInShape.map(({ pointIJK }) => pointIJK))).toEqual(
    sorted(under)
  );
  [0, 1, 2].forEach((channel) => {
    const values = under.map((pixel) => colorOf(...pixel)[channel]);

    expect(mean[channel]).toBeCloseTo(
      values.reduce((sum, value) => sum + value, 0) / values.length,
      6
    );
    expect(min[channel]).toBe(Math.min(...values));
    expect(max[channel]).toBe(Math.max(...values));
  });
}

describe.each(Object.keys(VIEWS))('On a video %s', (view) => {
  describe.each(SPACINGS)('with pixels of %d by %d mm', (sx, sy) => {
    // A measurement reads the video and changes nothing on it.
    beforeAll(() => openVideo([sx, sy], view));
    afterAll(closeVideo);

    it.each(Object.keys(SHAPES))(
      'the %s measures the pixels under it',
      (name) => expectPixelsUnder(SHAPES[name])
    );

    const areaShapes = Object.keys(SHAPES).filter(
      (name) => !SHAPES[name].squareOnly || sx === sy
    );

    it.each(areaShapes)('the %s has its area in mm²', (name) => {
      const shape = SHAPES[name];
      const { area, areaUnit } = measure(shape);

      expect(areaUnit).toBe('mm²');
      expect(area).toBeCloseTo(
        (shape.area * sx * sy) / screenPixelsPerPixel() ** 2,
        3
      );
    });

    it.each([
      ['spline', SplineROITool],
      ['livewire region', LivewireContourTool],
    ])('the %s has its area in mm²', (_name, Tool) => {
      const { area, calibrate } = new Tool().getCalibratedContourArea(
        viewport,
        viewport.getImageData(),
        SHAPES.freehand.polyline(viewport)
      );

      expect(calibrate.areaUnit).toBe('mm²');
      expect(area).toBeCloseTo(
        (outlineArea * sx * sy) / screenPixelsPerPixel() ** 2,
        3
      );
    });

    it('the probe reads the pixel at its point', () => {
      const tool = new ProbeTool();
      const annotation = {
        metadata: {},
        data: {
          handles: { points: [[61.2, 33.9, 0]] },
          cachedStats: { [TARGET]: {} },
        },
      };

      tool.getTargetImageData = () => viewport.getImageData();
      tool._calculateCachedStats(annotation, undefined, { viewport });
      expect(Array.from(annotation.data.cachedStats[TARGET].value)).toEqual(
        colorOf(61, 34)
      );
    });
  });
});

describe('On a video whose file gives a place and an orientation', () => {
  beforeAll(() =>
    openVideo([0.5, 1.25], 'turned', {
      origin: [-40, 12.5, 300],
      direction: [0, 1, 0, 0, 0, -1, -1, 0, 0],
    })
  );
  afterAll(closeVideo);

  it.each(Object.keys(SHAPES))('the %s measures the pixels under it', (name) =>
    expectPixelsUnder(SHAPES[name])
  );
});
