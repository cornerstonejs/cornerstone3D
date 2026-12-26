import {
  cache,
  Enums,
  geometryLoader,
  metaData,
  utilities,
} from '@cornerstonejs/core';
import {
  annotation,
  PlanarFreehandContourSegmentationTool as Freehand,
  segmentation,
  unload,
} from '../src';
import AnnotationToPointData from '../src/utilities/contours/AnnotationToPointData';

const { CLOSED_PLANAR, OPEN_NONPLANAR, OPEN_PLANAR, POINT } = Enums.ContourType;
const ids = ['types:0', 'types:1', 'types:2'];
const provider = (type, id) => {
  const z = ids.indexOf(id);
  if (z >= 0 && type === 'imagePlaneModule')
    return {
      frameOfReferenceUID: 'frame',
      imagePositionPatient: [0, 0, z],
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
    };
};
const line = (z) => [
  [1, 1, z],
  [9, 1, z],
  [9, 9, z],
  [1, 9, z],
];
// Its fitted plane is parallel to the images, and it lies on none of them.
const crossing = line(0).map(([x, y], i) => [x, y, 0.5 + (i % 2)]);

function load(...contours) {
  geometryLoader.createAndCacheGeometry('rt', {
    type: Enums.GeometryType.CONTOUR,
    geometryData: {
      id: 'rt',
      frameOfReferenceUID: 'frame',
      segmentIndex: 1,
      color: [1, 2, 3],
      data: contours.map((c) => ({ segmentIndex: 1, color: [1, 2, 3], ...c })),
    },
  });
  segmentation.addSegmentations([
    {
      segmentationId: 'rt',
      segments: { 1: {} },
      representation: {
        type: 'Contour',
        data: { geometryIds: ['rt'], referencedImageIds: ids },
      },
    },
  ]);
  return annotation.state.getAllAnnotations();
}
const typeOf = (item) =>
  AnnotationToPointData.convert(item, { segmentIndex: 1 }, { get() {} })
    .ContourSequence[0].ContourGeometricType;

let warn;
beforeEach(() => {
  metaData.addProvider(provider, 1e5);
  warn = jest
    .spyOn(utilities.logger.toolsLog.getLogger('importContourSets'), 'warn')
    .mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
  unload({ segmentationId: 'rt' });
  cache.removeGeometryLoadObject('rt');
  metaData.removeProvider(provider);
});

it('imports markers and open lines as open, with their type', () => {
  const items = load(
    { type: POINT, points: [[5, 5, 1]], referencedImageId: ids[1] },
    { type: OPEN_PLANAR, points: line(1) },
    { type: OPEN_NONPLANAR, points: crossing },
    { type: CLOSED_PLANAR, points: line(2) }
  );
  expect(
    items.map(({ data, metadata }) => [
      data.contour.closed,
      data.contour.geometricType,
      metadata.referencedImageId,
    ])
  ).toEqual([
    [false, POINT, ids[1]],
    [false, OPEN_PLANAR, ids[1]],
    [false, OPEN_NONPLANAR, undefined],
    [true, undefined, ids[2]],
  ]);
  expect(items.map(typeOf)).toEqual([
    POINT,
    OPEN_PLANAR,
    OPEN_NONPLANAR,
    CLOSED_PLANAR,
  ]);
});

it('keeps the image of a line that leaves it, without a warning', () => {
  const [path] = load({
    type: OPEN_NONPLANAR,
    points: crossing,
    referencedImageId: ids[0],
  });
  expect(path.metadata.referencedImageId).toBe(ids[0]);
  expect(warn).not.toHaveBeenCalled();
});

it('still corrects the wrong image of a line on one plane', () => {
  const [item] = load({
    type: OPEN_PLANAR,
    points: line(2),
    referencedImageId: ids[0],
  });
  expect(item.metadata.referencedImageId).toBe(ids[2]);
  expect(warn).toHaveBeenCalledTimes(1);
});

it('writes the type of what an edit made of a contour', () => {
  const [marker, open, path, ring] = load(
    { type: POINT, points: [[5, 5, 1]], referencedImageId: ids[1] },
    { type: OPEN_PLANAR, points: line(1) },
    { type: OPEN_NONPLANAR, points: crossing },
    { type: CLOSED_PLANAR, points: line(2) }
  );
  marker.data.contour.polyline.push([6, 5, 1]);
  open.data.contour.closed = true;
  path.data.contour.polyline.pop();
  ring.data.contour.closed = false;
  expect([marker, open, path, ring].map(typeOf)).toEqual([
    OPEN_PLANAR,
    CLOSED_PLANAR,
    OPEN_NONPLANAR,
    OPEN_PLANAR,
  ]);
});

it('does not take a marker for a small island', () => {
  load(
    { type: POINT, points: [[5, 5, 1]], referencedImageId: ids[1] },
    { type: CLOSED_PLANAR, points: line(2) }
  );
  segmentation.utilities.removeContourIslands('rt', 1);
  expect(annotation.state.getAllAnnotations().map(typeOf)).toEqual([POINT]);
});

it('draws an open line without a handle, and nothing for a plain marker', () => {
  const [marker, open] = load(
    { type: POINT, points: [[5, 5, 1]], referencedImageId: ids[1] },
    { type: OPEN_PLANAR, points: line(1) }
  );
  const tool = new Freehand({});
  const drawn = (item) => {
    const nodes = [];
    tool.renderContour(
      {
        viewport: {
          id: 'pane',
          getImageData: () => ({}),
          worldToCanvas: ([x, y]) => [x, y],
        },
      },
      {
        svgLayerElement: document.createElement('div'),
        svgNodeCacheForCanvas: {},
        getSvgNode() {},
        appendNode: (node) => nodes.push(node.tagName),
        setNodeTouched() {},
        clearUntouched() {},
      },
      item
    );
    return nodes;
  };
  expect(drawn(open)).toEqual(['polyline']);
  expect(drawn(marker)).toEqual([]);
});
