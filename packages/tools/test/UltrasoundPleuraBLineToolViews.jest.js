import { drawFan } from '../src/drawingSvg';
import UltrasoundPleuraBLineTool from '../src/tools/annotation/UltrasoundPleuraBLineTool/UltrasoundPleuraBLineTool';

let mockAnnotations = [];
jest.mock('../src/stateManagement/annotation/toolAnnotations', () => ({
  ...jest.requireActual('../src/stateManagement/annotation/toolAnnotations'),
  getToolAnnotations: () => mockAnnotations,
  getToolCandidates: () => mockAnnotations,
}));
jest.mock('../src/drawingSvg', () => ({
  ...jest.requireActual('../src/drawingSvg'),
  drawFan: jest.fn(),
  drawLine: jest.fn(),
  drawHandles: jest.fn(),
}));

const { PLEURA, BLINE } = UltrasoundPleuraBLineTool.USPleuraBLineAnnotationType;
const IMAGE_ID = 'imageId:us';

// A fan with its apex at the top of the image, opening downwards.
const fanGeometry = {
  center: [256, 10, 0],
  innerRadius: 50,
  outerRadius: 400,
  startAngle: 45,
  endAngle: 135,
};

const toRadians = (degrees) => (degrees * Math.PI) / 180;

function indexPointAt(angle, radius) {
  return [
    fanGeometry.center[0] + radius * Math.cos(toRadians(angle)),
    fanGeometry.center[1] + radius * Math.sin(toRadians(angle)),
    0,
  ];
}

function makeImageData(spacing) {
  const origin = [-120.5, 35.25, 12];
  return {
    indexToWorld: (index) =>
      index.map((value, axis) => origin[axis] + value * spacing[axis]),
    worldToIndex: (world) =>
      world.map((value, axis) => (value - origin[axis]) / spacing[axis]),
  };
}

/** A pane that shows the image turned by `rotation` degrees, after a flip. */
function makeViewport({ rotation, flip, spacing }) {
  const imageData = makeImageData(spacing);
  const middle = imageData.indexToWorld([256, 256, 0]);
  const cos = Math.cos(toRadians(rotation));
  const sin = Math.sin(toRadians(rotation));
  const engine = {};

  return {
    id: 'viewport',
    element: document.createElement('div'),
    getImageData: () => ({ imageData }),
    getCurrentImageId: () => IMAGE_ID,
    getRenderingEngine: () => engine,
    worldToCanvas: (world) => {
      const x = (flip ? -1 : 1) * (world[0] - middle[0]) * 1.5;
      const y = (world[1] - middle[1]) * 1.5;
      return [400 + cos * x - sin * y, 400 + sin * x + cos * y];
    },
  };
}

function makeLine(annotationType, [start, end], { imageData, reversed }) {
  const points = [indexPointAt(start, 200), indexPointAt(end, 200)].map(
    (point) => imageData.indexToWorld(point)
  );
  return {
    annotationUID: annotationType,
    metadata: { referencedImageId: IMAGE_ID },
    data: {
      annotationType,
      handles: {
        points: reversed ? points.reverse() : points,
        activeHandleIndex: null,
      },
    },
  };
}

function makeTool() {
  const tool = new UltrasoundPleuraBLineTool();
  tool.updateFanGeometryConfiguration({ ...fanGeometry });
  tool.configuration.drawDepthGuide = false;
  tool.filterInteractableAnnotationsForElement = (_element, items) => items;
  tool.getTargetId = () => IMAGE_ID;
  tool.getAnnotationStyle = () => ({});
  return tool;
}

/** Places along the arcs of a sector, from its start to its end. */
const STEPS = [0, 0.25, 0.5, 0.75, 1];

/** Points of the two arcs, on the canvas, for the arguments of `drawFan`. */
function outlineOf([
  ,
  ,
  ,
  center,
  innerRadius,
  outerRadius,
  from,
  to,
  options,
]) {
  const matrix = /^matrix\((.*)\)$/.exec(options.transform ?? '');
  const [a, b, c, d, e, f] = matrix
    ? matrix[1].split(' ').map(Number)
    : [1, 0, 0, 1, 0, 0];

  return [innerRadius, outerRadius].flatMap((radius) =>
    STEPS.map((step) => {
      const angle = toRadians(from + step * (to - from));
      const x = center[0] + radius * Math.cos(angle);
      const y = center[1] + radius * Math.sin(angle);
      return [a * x + c * y + e, b * x + d * y + f];
    })
  );
}

/** The same points, to a tenth of a pixel. A flip can turn their order. */
function expectSamePoints(points, expected) {
  const key = ([x, y]) => Math.round(x) * 1e4 + Math.round(y);
  const sorted = (list) => [...list].sort((p, q) => key(p) - key(q));
  sorted(points).forEach(([x, y], i) => {
    const [expectedX, expectedY] = sorted(expected)[i];
    expect(Math.abs(x - expectedX)).toBeLessThan(0.1);
    expect(Math.abs(y - expectedY)).toBeLessThan(0.1);
  });
}

const views = [0, 90, 180, 270].flatMap((rotation) =>
  [false, true].flatMap((flip) =>
    [
      [0.4, 0.4, 1],
      [0.3, 0.6, 1],
    ].map((spacing) => [
      `${rotation} degrees${flip ? ', flipped' : ''}, ${spacing[0]} x ${spacing[1]} mm pixels`,
      { rotation, flip, spacing },
    ])
  )
);

describe('UltrasoundPleuraBLineTool on a turned or flipped viewport', () => {
  beforeEach(() => {
    drawFan.mockClear();
  });

  describe.each(views)('%s', (_name, view) => {
    // The pleura from 60 to 120 degrees of the image, a B-line from 80 to 100
    const setLines = (viewport) => {
      const { imageData } = viewport.getImageData();
      mockAnnotations = [
        makeLine(PLEURA, [60, 120], { imageData }),
        makeLine(BLINE, [80, 100], { imageData, reversed: true }),
      ];
    };

    it('gives the share of the pleura that the B-line covers', () => {
      const viewport = makeViewport(view);
      setLines(viewport);

      expect(makeTool().calculateBLinePleuraPercentage(viewport)).toBeCloseTo(
        100 / 3
      );
    });

    it('shades the sector of each line', () => {
      const viewport = makeViewport(view);
      const { imageData } = viewport.getImageData();
      setLines(viewport);

      makeTool().renderAnnotation({ viewport }, {});

      expect(drawFan).toHaveBeenCalledTimes(2);

      const toCanvas = (index) =>
        viewport.worldToCanvas(imageData.indexToWorld(index));

      [
        [60, 120],
        [80, 100],
      ].forEach(([start, end], call) => {
        const drawn = outlineOf(drawFan.mock.calls[call]);
        const expected = [
          fanGeometry.innerRadius,
          fanGeometry.outerRadius,
        ].flatMap((radius) =>
          STEPS.map((step) =>
            toCanvas(indexPointAt(start + step * (end - start), radius))
          )
        );
        expectSamePoints(drawn, expected);
      });
    });
  });
});

it('drawFan draws in the space of its transform', () => {
  const nodes = [];
  const helper = {
    getSvgNode: () => undefined,
    appendNode: (node) => nodes.push(node),
  };
  const draw = (options) =>
    jest
      .requireActual('../src/drawingSvg')
      .drawFan(helper, 'uid', 'fan', [0, 0], 1, 2, 0, 90, options);

  draw({ transform: 'matrix(1 0 0 2 5 6)' });
  draw({});

  expect(nodes.map((node) => node.getAttribute('transform'))).toEqual([
    'matrix(1 0 0 2 5 6)',
    null,
  ]);
});
