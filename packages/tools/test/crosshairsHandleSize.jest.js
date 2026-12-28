jest.mock('../src/drawingSvg', () => ({
  ...jest.requireActual('../src/drawingSvg'),
  drawHandles: jest.fn(),
  drawLine: jest.fn(),
}));
jest.mock('../src/utilities/triggerAnnotationRender', () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('../src/utilities/viewportFilters', () => ({
  ...jest.requireActual('../src/utilities/viewportFilters'),
  getViewportsWithToolToRender: jest.fn(() => ['all panes of the tool']),
}));

import { Events } from '../src/enums';
import { drawHandles } from '../src/drawingSvg';
import { state } from '../src/store/state';
import triggerAnnotationRender from '../src/utilities/triggerAnnotationRender';
import CrosshairsTool from '../src/tools/CrosshairsTool';

const SIZE = 200;
const CENTER = [0, 0, 0];

/** A pane that looks along `normal`, with 1 mm per pixel around the centre. */
function createPane(id, normal, right, down) {
  const element = document.createElement('div');

  Object.defineProperty(element, 'clientWidth', { value: SIZE });
  Object.defineProperty(element, 'clientHeight', { value: SIZE });
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  return {
    id,
    element,
    getDisplaySets: () => [],
    getViewReference: () => ({
      cameraFocalPoint: [...CENTER],
      viewPlaneNormal: [...normal],
      viewUp: down.map((value) => -value),
    }),
    worldToCanvas: (world) => [
      dot(world, right) + SIZE / 2,
      dot(world, down) + SIZE / 2,
    ],
    canvasToWorld: ([x, y]) =>
      right.map(
        (value, axis) => value * (x - SIZE / 2) + down[axis] * (y - SIZE / 2)
      ),
  };
}

/** The pointers of a machine, as its media queries tell them. */
function setPointers({ primary, others = [] }) {
  window.matchMedia = jest.fn((query) => {
    const [, any, kind] = /\((any-)?pointer:\s*(\w+)\)/.exec(query);

    return {
      matches: kind === primary || (!!any && others.includes(kind)),
    };
  });
}

const TOUCH_LAPTOP = { primary: 'fine', others: ['coarse'] };
const PHONE = { primary: 'coarse' };
const DESKTOP = { primary: 'fine' };

function createScene(configuration = {}) {
  const panes = [
    createPane('axial', [0, 0, -1], [1, 0, 0], [0, 1, 0]),
    createPane('sagittal', [1, 0, 0], [0, 1, 0], [0, 0, -1]),
    createPane('coronal', [0, -1, 0], [1, 0, 0], [0, 0, -1]),
  ];
  const renderingEngine = {
    getViewport: (id) => panes.find((pane) => pane.id === id),
  };
  const annotations = panes.map(({ id }) => ({
    annotationUID: id,
    metadata: {},
    data: {
      viewportId: id,
      activeViewportIds: [],
      handles: {
        activeOperation: null,
        rotationPoints: [],
        slabThicknessPoints: [],
      },
    },
  }));
  const [axial] = panes;
  const [annotation] = annotations;
  const { element } = axial;
  const tool = new CrosshairsTool({ configuration });

  tool.toolCenter = CENTER;
  tool._getAnnotations = () => annotations;
  tool.filterInteractableAnnotationsForElement = () => [annotation];
  tool._getSlabHandleDistance = () => 10;
  tool._syncVolumeListenersWithToolGroup = jest.fn();
  tool._recomputeToolCenterFromAbsoluteCameras = jest.fn();
  tool.getHandleNearImagePoint = (_element, _annotation, canvas, proximity) =>
    tool._getRotationHandleNearImagePoint(
      axial,
      annotation,
      canvas,
      proximity
    ) ??
    tool._getSlabThicknessHandleNearImagePoint(
      axial,
      annotation,
      canvas,
      proximity
    );
  tool._pointNearTool = (_element, _annotation, canvas, proximity) => {
    const near = Math.abs(canvas[1] - SIZE / 2) < proximity;

    if (near) {
      annotation.data.activeViewportIds = ['coronal'];
      annotation.data.handles.activeOperation = 1;
    }

    return near;
  };

  /** The sizes of the handles in the axial pane, each once. */
  const draw = () => {
    drawHandles.mockClear();
    tool.renderAnnotation({ viewport: axial, renderingEngine }, {});

    return [
      ...new Set(drawHandles.mock.calls.map(([, , , , o]) => o.handleRadius)),
    ];
  };
  const event = (eventName, canvas) => ({
    detail: { element, eventName, currentPoints: { canvas } },
    preventDefault: jest.fn(),
  });
  const press = (eventName, canvas) => {
    const evt = event(eventName, canvas);

    tool.getHandleNearImagePoint(element, annotation, canvas, 6);
    tool.handleSelectedCallback(evt, annotation);
  };

  draw();

  return {
    draw,
    /** A point of a handle of the coronal line, which is horizontal here. */
    handle: (kind) => {
      const points = annotation.data.handles[kind];
      const [world] = points.find(([, pane]) => pane.id === 'coronal');

      return axial.worldToCanvas(world);
    },
    moveMouse: (canvas) =>
      tool.mouseMoveCallback(event(Events.MOUSE_MOVE, canvas), [annotation]),
    pressMouse: (canvas) => press(Events.MOUSE_DOWN, canvas),
    releaseMouse: (canvas) => tool._endCallback(event(Events.MOUSE_UP, canvas)),
    touch: (canvas) => press(Events.TOUCH_START, canvas),
    endTouch: (canvas) => tool._endCallback(event(Events.TOUCH_END, canvas)),
  };
}

const AWAY = [10, 10];
const ON_LINE = [100, 100];
const HANDLES = ['rotationPoints', 'slabThicknessPoints'];

describe('the size of the handles of CrosshairsTool', () => {
  const { matchMedia, devicePixelRatio } = window;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    window.matchMedia = matchMedia;
    window.devicePixelRatio = devicePixelRatio;
    state.isInteractingWithTool = false;
  });

  describe.each(HANDLES)('through a drag of one of the %s', (kind) => {
    it('stays small for a mouse on a laptop with a touch screen', () => {
      setPointers(TOUCH_LAPTOP);
      const scene = createScene();
      const handle = scene.handle(kind);

      expect(scene.draw()).toEqual([]);
      scene.moveMouse(ON_LINE);
      expect(scene.draw()).toEqual([3]);
      scene.moveMouse(handle);
      expect(scene.draw()).toEqual([3]);
      scene.pressMouse(handle);
      expect(scene.draw()).toEqual([3]);
      scene.releaseMouse(handle);
      scene.moveMouse(ON_LINE);
      expect(scene.draw()).toEqual([3]);
      scene.moveMouse(AWAY);
      expect(scene.draw()).toEqual([]);
    });

    it('stays large for a finger on a phone', () => {
      setPointers(PHONE);
      const scene = createScene();
      const handle = scene.handle(kind);

      expect(scene.draw()).toEqual([9]);
      scene.touch(handle);
      expect(scene.draw()).toEqual([9]);
      scene.endTouch(handle);
      expect(scene.draw()).toEqual([9]);
    });

    it('follows the pointer in use on a laptop with a touch screen', () => {
      setPointers(TOUCH_LAPTOP);
      const scene = createScene();
      const handle = scene.handle(kind);

      scene.touch(handle);
      expect(triggerAnnotationRender).toHaveBeenCalledWith([
        'all panes of the tool',
      ]);
      expect(scene.draw()).toEqual([9]);
      scene.endTouch(handle);
      expect(scene.draw()).toEqual([9]);

      triggerAnnotationRender.mockClear();
      scene.moveMouse(AWAY);
      expect(triggerAnnotationRender).toHaveBeenCalledTimes(1);
      expect(scene.draw()).toEqual([]);
      scene.moveMouse(AWAY);
      expect(triggerAnnotationRender).toHaveBeenCalledTimes(1);
      scene.moveMouse(handle);
      expect(scene.draw()).toEqual([3]);
    });

    it('stays the one that mobile.enabled asks for, whatever the pointer', () => {
      setPointers(DESKTOP);
      const large = createScene({ mobile: { enabled: true } });

      expect(large.draw()).toEqual([9]);
      large.moveMouse(large.handle(kind));
      expect(large.draw()).toEqual([9]);
      large.pressMouse(large.handle(kind));
      expect(large.draw()).toEqual([9]);

      setPointers(PHONE);
      const small = createScene({ mobile: { enabled: false } });

      expect(small.draw()).toEqual([]);
      small.touch(small.handle(kind));
      expect(small.draw()).toEqual([3]);
    });

    it('counts the device pixels with enableHDPIHandles', () => {
      window.devicePixelRatio = 2;
      setPointers(DESKTOP);
      const scene = createScene({ enableHDPIHandles: true });

      scene.moveMouse(ON_LINE);
      expect(scene.draw()).toEqual([6]);
      scene.moveMouse(scene.handle(kind));
      expect(scene.draw()).toEqual([6]);
    });
  });

  it('locks the other tools out of a mouse drag, and not out of a touch', () => {
    setPointers(TOUCH_LAPTOP);
    const scene = createScene();
    const handle = scene.handle('rotationPoints');

    scene.pressMouse(handle);
    expect(state.isInteractingWithTool).toBe(true);
    scene.releaseMouse(handle);
    scene.touch(handle);
    expect(state.isInteractingWithTool).toBe(false);
  });
});
