import { drawFan, drawLine } from '../src/drawingSvg';
import UltrasoundPleuraBLineTool from '../src/tools/annotation/UltrasoundPleuraBLineTool/UltrasoundPleuraBLineTool';

const mockAnnotations = [];
jest.mock('../src/stateManagement/annotation/annotationState', () => ({
  ...jest.requireActual('../src/stateManagement/annotation/annotationState'),
  addAnnotation: (annotation) => {
    mockAnnotations.push(annotation);
    return annotation.annotationUID;
  },
  getAnnotations: () => mockAnnotations,
  getAnnotation: (annotationUID) =>
    mockAnnotations.find((a) => a.annotationUID === annotationUID),
}));
jest.mock('../src/drawingSvg', () => ({
  ...jest.requireActual('../src/drawingSvg'),
  drawFan: jest.fn(),
  drawLine: jest.fn(),
  drawHandles: jest.fn(),
}));
jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getEnabledElementByViewportId: () => ({}),
}));
jest.mock(
  '../src/utilities/triggerAnnotationRenderForViewportIds',
  () => () => undefined
);

const { PLEURA, BLINE } = UltrasoundPleuraBLineTool.USPleuraBLineAnnotationType;
const IMAGE_ID = 'imageId:us';
const VIEWPORT_ID = 'viewport';

// A fan with its apex at the top of the image, opening downwards.
const fanGeometry = {
  center: [256, 10, 0],
  innerRadius: 50,
  outerRadius: 400,
  startAngle: 45,
  endAngle: 135,
};

// Real patient coordinates: a non-zero origin and pixels that are not 1 mm.
const origin = [-120.5, 35.25, 12];
const spacing = [0.3, 0.3, 1];
const imageData = {
  indexToWorld: (index) =>
    index.map((value, axis) => origin[axis] + value * spacing[axis]),
  worldToIndex: (world) =>
    world.map((value, axis) => (value - origin[axis]) / spacing[axis]),
};

const viewport = {
  id: VIEWPORT_ID,
  element: document.createElement('div'),
  getImageData: () => ({ imageData }),
  getCurrentImageId: () => IMAGE_ID,
  getRenderingEngine: () => ({}),
  worldToCanvas: (world) => {
    const index = imageData.worldToIndex(world);
    return [index[0] * 1.5, index[1] * 1.5];
  },
};

function worldPointAt(angle, radius = 200) {
  const radians = (angle * Math.PI) / 180;
  return imageData.indexToWorld([
    fanGeometry.center[0] + radius * Math.cos(radians),
    fanGeometry.center[1] + radius * Math.sin(radians),
    0,
  ]);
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

function hydrate(angles, options) {
  return UltrasoundPleuraBLineTool.hydrate(
    VIEWPORT_ID,
    angles.map((angle) => worldPointAt(angle)),
    options
  );
}

describe('UltrasoundPleuraBLineTool.hydrate', () => {
  beforeEach(() => {
    mockAnnotations.length = 0;
    jest
      .spyOn(UltrasoundPleuraBLineTool, 'hydrateBase')
      .mockImplementation(
        (ToolClass, _enabledElement, _points, options = {}) => ({
          FrameOfReferenceUID: 'for',
          referencedImageId: options.referencedImageId ?? IMAGE_ID,
          viewPlaneNormal: [0, 0, -1],
          viewUp: [0, -1, 0],
          instance: options.toolInstance || new ToolClass(),
          viewport,
        })
      );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('stores the annotation type given in the options on the annotation data', () => {
    hydrate([60, 120], { annotationType: PLEURA });
    hydrate([80, 100], { annotationType: BLINE });

    expect(mockAnnotations.map((a) => a.data.annotationType)).toEqual([
      PLEURA,
      BLINE,
    ]);
    // It is a property of the line, not of where it was drawn.
    expect(mockAnnotations[0].metadata).not.toHaveProperty('annotationType');
  });

  it('counts hydrated lines in the B-line share of the pleura', () => {
    // Pleura from 60 to 120 degrees, B-line from 80 to 100 degrees: 1/3.
    hydrate([60, 120], { annotationType: PLEURA });
    hydrate([80, 100], { annotationType: BLINE });

    expect(makeTool().calculateBLinePleuraPercentage(viewport)).toBeCloseTo(
      (100 * 20) / 60,
      6
    );
  });

  it('draws hydrated lines and their sectors', () => {
    hydrate([60, 120], { annotationType: PLEURA });
    hydrate([80, 100], { annotationType: BLINE });
    const [pleura, bLine] = mockAnnotations;
    drawLine.mockClear();
    drawFan.mockClear();

    makeTool().renderAnnotation({ viewport }, {});

    const drawnLines = drawLine.mock.calls.map((call) => call[1]);
    const drawnFans = drawFan.mock.calls.map((call) => call[1]);
    expect(drawnLines).toEqual([pleura.annotationUID, bLine.annotationUID]);
    expect(drawnFans).toEqual([pleura.annotationUID, bLine.annotationUID]);
  });

  it('gives a line without a type the active type of the tool instance', () => {
    hydrate([60, 120]);
    const toolInstance = makeTool();
    toolInstance.setActiveAnnotationType(PLEURA);
    hydrate([60, 120], { toolInstance });

    expect(mockAnnotations.map((a) => a.data.annotationType)).toEqual([
      BLINE,
      PLEURA,
    ]);
  });

  it('returns the hydrated annotation', () => {
    const annotation = hydrate([60, 120], { annotationType: PLEURA });

    expect(annotation).toBe(mockAnnotations[0]);
  });

  it('does not add a line with fewer than two points', () => {
    expect(hydrate([60], { annotationType: PLEURA })).toBeUndefined();
    expect(hydrate([], { annotationType: PLEURA })).toBeUndefined();

    expect(mockAnnotations).toEqual([]);
    const tool = makeTool();
    expect(() => tool.renderAnnotation({ viewport }, {})).not.toThrow();
    expect(() => tool.calculateBLinePleuraPercentage(viewport)).not.toThrow();
  });

  it('gives a hydrated line no active handle, like a drawn line', () => {
    const annotation = hydrate([60, 120], { annotationType: PLEURA });

    expect(annotation.data.handles.activeHandleIndex).toBeNull();
  });

  it('keeps the other options in the metadata (guard)', () => {
    hydrate([60, 120], {
      annotationType: PLEURA,
      annotationUID: 'uid-1',
      referencedImageId: 'imageId:other',
      viewUp: [0, -1, 0],
    });

    const [annotation] = mockAnnotations;
    expect(annotation.annotationUID).toBe('uid-1');
    expect(annotation.metadata.referencedImageId).toBe('imageId:other');
    expect(annotation.metadata.viewUp).toEqual([0, -1, 0]);
    expect(annotation.metadata.toolName).toBe(
      UltrasoundPleuraBLineTool.toolName
    );
  });
});
