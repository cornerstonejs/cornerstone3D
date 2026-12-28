jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getEnabledElementByViewportId: jest.fn(),
}));
jest.mock('../src/drawingSvg', () => ({ drawLine: jest.fn() }));

import {
  Enums,
  getEnabledElementByViewportId,
  metaData,
} from '@cornerstonejs/core';
import { drawLine } from '../src/drawingSvg';
import ReferenceLinesTool from '../src/tools/ReferenceLinesTool';

const IMAGE_ID = 'referenceLines:target';
const COLUMNS = 96;
const ROWS = 80;
const RIGHT = COLUMNS - 1;
const BOTTOM = ROWS - 1;
const PIXELS_PER_MM = 2;

/**
 * Draws the reference line of a source plane that stands upright on an axial
 * image and cuts it from the pixel `start` to the pixel `end`, and gives the
 * ends of the drawn line as pixels of the image.
 */
function drawReferenceLine(start, end, [columnSpacing, rowSpacing]) {
  const toWorld = ([column, row], z) => [
    column * columnSpacing,
    row * rowSpacing,
    z,
  ];
  // The source image is larger than the target image on every side.
  const along = (t) => [
    start[0] + (end[0] - start[0]) * t,
    start[1] + (end[1] - start[1]) * t,
  ];
  const [from, to] = [along(-1), along(2)];
  const [fromWorld, toWorldEnd] = [toWorld(from, 0), toWorld(to, 0)];
  const length = Math.hypot(
    toWorldEnd[0] - fromWorld[0],
    toWorldEnd[1] - fromWorld[1]
  );

  const viewport = (id, viewPlaneNormal, viewUp) => ({
    id,
    type: Enums.ViewportType.PLANAR,
    getFrameOfReferenceUID: () => 'frameOfReference',
    getRenderingEngine: () => undefined,
    getViewReference: () => ({
      cameraFocalPoint: [0, 0, 0],
      viewPlaneNormal,
      viewUp,
    }),
    worldToCanvas: ([x, y]) => [x * PIXELS_PER_MM, y * PIXELS_PER_MM],
  });
  const target = viewport('target', [0, 0, -1], [0, -1, 0]);
  const source = viewport(
    'source',
    [
      (toWorldEnd[1] - fromWorld[1]) / length,
      -(toWorldEnd[0] - fromWorld[0]) / length,
      0,
    ],
    [0, 0, 1]
  );
  getEnabledElementByViewportId.mockReturnValue({ viewport: source });

  const provider = (type, imageId) =>
    type === 'imagePlaneModule' && imageId === IMAGE_ID
      ? {
          rowCosines: [1, 0, 0],
          columnCosines: [0, 1, 0],
          imagePositionPatient: [0, 0, 0],
          rowPixelSpacing: rowSpacing,
          columnPixelSpacing: columnSpacing,
        }
      : undefined;
  const tool = new ReferenceLinesTool({
    configuration: { sourceViewportId: 'source', showFullDimension: true },
  });
  tool.getTargetId = () => `imageId:${IMAGE_ID}`;
  tool.getReferencedImageId = () => IMAGE_ID;
  tool.getTargetImageData = () => ({
    dimensions: [COLUMNS, ROWS, 1],
    imageData: { indexToWorld: ([i, j]) => toWorld([i, j], 0) },
  });
  tool.editData = {
    sourceViewportId: 'source',
    annotation: {
      annotationUID: 'line',
      metadata: {},
      data: {
        handles: {
          points: [
            toWorld(from, 100),
            toWorld(to, 100),
            toWorld(from, -100),
            toWorld(to, -100),
          ],
        },
      },
    },
  };

  drawLine.mockClear();
  metaData.addProvider(provider, 10000);
  try {
    tool.renderAnnotation({ viewport: target }, {});
  } finally {
    metaData.removeProvider(provider);
  }

  expect(drawLine).toHaveBeenCalledTimes(1);

  return drawLine.mock.calls[0]
    .slice(3, 5)
    .map(([x, y]) => [
      x / PIXELS_PER_MM / columnSpacing,
      y / PIXELS_PER_MM / rowSpacing,
    ]);
}

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

describe('ReferenceLinesTool with showFullDimension', () => {
  describe.each([
    ['square pixels', [1, 1]],
    ['pixels wider than high', [1.5, 0.5]],
  ])('on an image of %s', (_, spacing) => {
    it.each([
      ['no corner', [0, 30], [RIGHT, 60]],
      ['the top left corner', [0, 0], [RIGHT, 40]],
      ['the top right corner', [RIGHT, 0], [0, 40]],
      ['the bottom right corner', [RIGHT, BOTTOM], [0, 40]],
      ['the bottom left corner', [0, BOTTOM], [RIGHT, 40]],
      ['the top right and bottom left corners', [RIGHT, 0], [0, BOTTOM]],
      ['the top left and bottom right corners', [0, 0], [RIGHT, BOTTOM]],
      ['a point next to the top right corner', [RIGHT - 0.3, 0], [0, 40]],
      [
        'a point next to the bottom right corner',
        [RIGHT, BOTTOM - 0.2],
        [0, 9],
      ],
    ])('draws a line through %s from edge to edge', (_, start, end) => {
      const drawn = drawReferenceLine(start, end, spacing);
      const [first, last] =
        distance(drawn[0], start) < distance(drawn[1], start)
          ? drawn
          : [...drawn].reverse();

      // The ends lie on the edges, within the half pixel around them.
      expect(distance(first, start)).toBeLessThan(1);
      expect(distance(last, end)).toBeLessThan(1);
    });
  });
});
