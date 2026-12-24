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
const normalize = (degrees) => ((degrees % 360) + 360) % 360;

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
      const apex = toCanvas(fanGeometry.center);

      [
        [60, 120],
        [80, 100],
      ].forEach(([start, end], call) => {
        const [, , , center, , , canvasStart, canvasEnd] =
          drawFan.mock.calls[call];
        expect(center[0]).toBeCloseTo(apex[0]);
        expect(center[1]).toBeCloseTo(apex[1]);

        // Every direction from the apex is shaded exactly when its angle in
        // the image is between the two ends of the line.
        const shaded = [];
        const expected = [];
        for (let angle = 1; angle < 360; angle += 2) {
          const [x, y] = toCanvas(indexPointAt(angle, 200));
          const canvasAngle =
            (Math.atan2(y - apex[1], x - apex[0]) * 180) / Math.PI;
          if (normalize(canvasAngle - canvasStart) <= canvasEnd - canvasStart) {
            shaded.push(angle);
          }
          if (angle > start && angle < end) {
            expected.push(angle);
          }
        }
        expect(shaded).toEqual(expected);
      });
    });
  });
});
