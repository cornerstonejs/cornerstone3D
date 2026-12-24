import {
  addTool,
  AngleTool,
  annotation,
  BidirectionalTool,
  CircleROITool,
  EllipticalROITool,
  Enums,
  HeightTool,
  LengthTool,
  RectangleROITool,
  ToolGroupManager,
  utilities,
} from '../src';
import { setPointerHeld } from '../src/eventListeners/pointerState';
import { history, openBrushScene } from './brushScene';

const { MOUSE_DOWN, MOUSE_DOWN_ACTIVATE, MOUSE_UP } = Enums.Events;

/** The points of a finding around a center. The image has 16 x 16 pixels of
 * 1 mm, and points are pixel positions. */
const shapes = {
  Angle: ([x, y]) => [
    [x - 2, y - 2],
    [x, y],
    [x + 2, y - 2],
  ],
  Bidirectional: ([x, y]) => [
    [x - 2, y],
    [x + 2, y],
    [x, y - 1],
    [x, y + 1],
  ],
  CircleROI: ([x, y]) => [
    [x, y],
    [x, y - 2],
    [x, y + 2],
    [x - 2, y],
    [x + 2, y],
  ],
  EllipticalROI: ([x, y]) => [
    [x, y - 3],
    [x, y + 3],
    [x - 2, y],
    [x + 2, y],
  ],
  Height: ([x, y]) => [
    [x, y - 2],
    [x, y + 2],
  ],
  Length: ([x, y]) => [
    [x - 2, y],
    [x + 2, y],
  ],
  RectangleROI: ([x, y]) => [
    [x - 2, y - 2],
    [x + 2, y - 2],
    [x - 2, y + 2],
    [x + 2, y + 2],
  ],
};
const INSIDE = [5, 5];
/** Past the lower right corner of the image. */
const OUTSIDE = [14.5, 14.5];

let scene;
let element;
let tool;
let serial = 0;

beforeAll(() => {
  for (const item of [
    AngleTool,
    BidirectionalTool,
    CircleROITool,
    EllipticalROITool,
    HeightTool,
    LengthTool,
    RectangleROITool,
  ])
    addTool(item);
});

async function open(toolName) {
  scene = await openBrushScene();
  element = scene.viewport.element;
  const group = ToolGroupManager.getToolGroup(scene.key);
  group.addTool(toolName, { preventHandleOutsideImage: true });
  group.setToolActive(toolName, { bindings: [{ mouseButton: 1 }] });
  tool = group.getToolInstance(toolName);
}

afterEach(() => {
  annotation.state.removeAllAnnotations();
  scene?.close();
  scene = undefined;
});

const canvasOf = ([x, y]) => scene.viewport.worldToCanvas([x, y, 0]);
const kept = ({ annotationUID }) =>
  annotation.state.getAnnotation(annotationUID) !== undefined;

async function render() {
  utilities.triggerAnnotationRender([scene.viewport]);
  await scene.rendered();
}

/** Press on a pixel position. */
function press(from) {
  const at = (canvas) => ({
    page: canvas,
    client: canvas,
    canvas,
    world: scene.viewport.canvasToWorld(canvas),
  });
  const start = at(canvasOf(from));
  let last = start;
  const send = (name, points) => {
    const event = new CustomEvent(name, {
      cancelable: true,
      detail: {
        eventName: name,
        element,
        viewportId: scene.viewport.id,
        renderingEngineId: scene.viewport.renderingEngineId,
        startPoints: start,
        lastPoints: last,
        currentPoints: points,
        deltaPoints: Object.fromEntries(
          Object.keys(points).map((key) => [
            key,
            points[key].map((value, i) => value - last[key][i]),
          ])
        ),
        mouseButton: 1,
        event: { timeStamp: 1, preventDefault() {}, stopPropagation() {} },
      },
    });
    last = points;
    element.dispatchEvent(event);
    return event;
  };
  setPointerHeld('mouse', true);
  if (!send(MOUSE_DOWN, start).defaultPrevented)
    send(MOUSE_DOWN_ACTIVATE, start);
  return {
    release() {
      send(MOUSE_UP, last);
      setPointerHeld('mouse', false);
    },
  };
}

function store(center) {
  const toolName = tool.getToolName();
  const record = {
    annotationUID: `${toolName}-${++serial}`,
    highlighted: false,
    isVisible: true,
    invalidated: true,
    metadata: { toolName, ...scene.viewport.getViewReference() },
    data: {
      label: '',
      cachedStats: {},
      handles: {
        points: shapes[toolName](center).map(([x, y]) => [x, y, 0]),
        activeHandleIndex: null,
        // Away from every finding, so that a press never lands on it.
        textBox: { hasMoved: true, worldPosition: [1, 14, 0] },
      },
    },
  };
  annotation.state.addAnnotation(record, { viewport: scene.viewport });
  return record;
}

const handle = (record, index) => record.data.handles.points[index];

describe('a click on a saved finding with preventHandleOutsideImage', () => {
  describe.each(Object.keys(shapes))('%s', (toolName) => {
    beforeEach(() => open(toolName));

    it.each([
      ['before', [OUTSIDE, INSIDE]],
      ['after', [INSIDE, OUTSIDE]],
    ])(
      'keeps one inside the image, with one past the edge drawn %s it',
      async (_order, centers) => {
        const records = centers.map(store);
        await render();
        const inside = records[centers.indexOf(INSIDE)];

        press(handle(inside, 1)).release();
        await render();

        expect(records.map(kept)).toEqual([true, true]);
        expect(history.canUndo).toBe(false);
      }
    );

    it('keeps one past the edge', async () => {
      const outside = store(OUTSIDE);
      await render();

      press(handle(outside, 0)).release();
      await render();

      expect(kept(outside)).toBe(true);
      expect(history.canUndo).toBe(false);
    });
  });
});
