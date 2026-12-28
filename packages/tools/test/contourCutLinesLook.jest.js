import {
  addTool,
  context,
  PlanarFreehandContourSegmentationTool as Freehand,
  removeTool,
  segmentation,
  ToolGroupManager,
} from '../src';
import { observe, unobserve } from '../src/display/mounted';
import { resetDisplay } from '../src/display';
import { drawAsOutline } from '../src/display/projectedContours';
import { defaultSegmentationStateManager as masks } from '../src/stateManagement/segmentation/SegmentationStateManager';

const groupId = 'cut lines look';
const viewport = {
  id: 'pane',
  renderingEngineId: 'engine',
  type: 'planar',
  element: document.createElement('div'),
  getFrameOfReferenceUID: () => 'frame',
  getDisplaySets: () => [{ displaySetId: 'series' }],
  getViewReference: () => ({ FrameOfReferenceUID: 'frame' }),
  getViewState: () => ({}),
  worldToCanvas: ([x, y]) => [x, y],
  getImageData: () => ({}),
};

/** A square of 20 mm of segment 1, as the cut of a slice gives it. */
function cut(uid) {
  return {
    annotationUID: uid,
    isLocked: true,
    metadata: {
      toolName: Freehand.toolName,
      FrameOfReferenceUID: 'frame',
      viewPlaneNormal: [0, 0, 1],
    },
    data: {
      segmentation: { segmentationId: 'mask', segmentIndex: 1 },
      handles: { points: [] },
      contour: {
        closed: true,
        polyline: [
          [0, 0, 5],
          [20, 0, 5],
          [20, 20, 5],
          [0, 20, 5],
        ],
      },
    },
  };
}

/** Draws one contour as the annotation render does, and gives the fill
 * opacity and the stroke width of each path. */
function draw(group, item) {
  const tool = group.getToolInstance(Freehand.toolName);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const nodes = new Map();

  tool.renderAnnotationInstance({
    enabledElement: { viewport, renderingEngine: {} },
    targetId: 'target',
    annotation: item,
    annotationStyle: tool.getAnnotationStyle({
      annotation: item,
      styleSpecifier: {
        toolName: Freehand.toolName,
        viewport,
        viewportId: viewport.id,
        annotationUID: item.annotationUID,
      },
    }),
    svgDrawingHelper: {
      svgLayerElement: svg,
      svgNodeCacheForCanvas: {},
      getSvgNode: (key) => nodes.get(key),
      appendNode: (node, key) => {
        nodes.set(key, node);
        svg.appendChild(node);
      },
      setNodeTouched: () => undefined,
      clearUntouched: () => undefined,
    },
  });

  return [...svg.querySelectorAll('path')].map((path) => [
    Number(path.getAttribute('fill-opacity')),
    Number(path.getAttribute('stroke-width')),
  ]);
}

describe('the cut of a slice whose contours do not form regions', () => {
  let group;

  beforeEach(() => {
    addTool(Freehand);
    segmentation.addSegmentations([
      {
        segmentationId: 'mask',
        segments: { 1: {} },
        representation: { type: 'Contour' },
        source: { FrameOfReferenceUID: 'frame' },
      },
    ]);
    observe(viewport, {
      current: [
        {
          segmentationId: 'mask',
          type: 'Contour',
          visible: true,
          segments: { 1: { visible: true } },
        },
      ],
      cleanup: new Set(),
      dispose() {},
    });
    context.forViewport(viewport).configure({ activeSegmentationId: 'mask' });
    group = ToolGroupManager.createToolGroup(groupId);
    group.addTool(Freehand.toolName);
  });

  afterEach(() => {
    ToolGroupManager.destroyToolGroup(groupId);
    unobserve(viewport);
    removeTool(Freehand);
    resetDisplay();
    masks.resetState();
  });

  it('draws its lines without a fill, in the outline of the segment, and a region of a cut with the fill of the segment', () => {
    const lines = cut('lines');

    drawAsOutline(lines);
    segmentation.setDefaultStyle('Contour', { outlineWidth: 2 });

    // The defaults of the active segmentation fill a region at 0.5.
    expect(draw(group, cut('region'))).toEqual([[0.5, 2]]);
    expect(draw(group, lines)).toEqual([[0, 2]]);
  });
});
