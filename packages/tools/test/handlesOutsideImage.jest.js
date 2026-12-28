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

const { MOUSE_DOWN, MOUSE_DOWN_ACTIVATE, MOUSE_DRAG, MOUSE_MOVE, MOUSE_UP } =
  Enums.Events;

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

async function open(toolName, preventHandleOutsideImage = true) {
  scene = await openBrushScene();
  element = scene.viewport.element;
  const group = ToolGroupManager.getToolGroup(scene.key);
  group.addTool(toolName, { preventHandleOutsideImage });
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

/** Press on a pixel position. The result continues the drag. */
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
    move: (to) => send(MOUSE_DRAG, at(canvasOf(to))),
    /** Move with the button up, between two clicks. */
    hover: (to) => send(MOUSE_MOVE, at(canvasOf(to))),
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

/** Draw a finding with one drag, and return it if the tool kept it. */
function draw(from, to) {
  const before = new Set(annotation.state.getAllAnnotations());
  const drag = press(from);
  drag.move(to);
  drag.release();
  return annotation.state
    .getAllAnnotations()
    .find((record) => !before.has(record));
}

const handle = (record, index) => record.data.handles.points[index];
/** A position on the line of the finding at INSIDE, away from its handles. */
const onOutline = {
  EllipticalROI: [5 + 2 * Math.SQRT1_2, 5 + 3 * Math.SQRT1_2],
  Height: INSIDE,
};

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

describe.each(['Height', 'EllipticalROI'])(
  '%s with preventHandleOutsideImage',
  (toolName) => {
    beforeEach(() => open(toolName));

    it('keeps a drawing inside the image', () => {
      expect(draw([5, 5], [7, 8])).toBeDefined();
      expect(history.canUndo).toBe(true);
    });

    it('removes a drawing past the edge before the first repaint', () => {
      expect(draw([13, 13], [14, 20])).toBeUndefined();
      expect(history.canUndo).toBe(false);
    });

    it('keeps the next drawing after one was removed', async () => {
      expect(draw([13, 13], [14, 20])).toBeUndefined();
      await render();
      expect(draw([5, 5], [7, 8])).toBeDefined();
    });

    it('keeps a drawing beside a saved finding past the edge', async () => {
      const outside = store(OUTSIDE);
      await render();
      const drawn = draw([5, 5], [7, 8]);
      await render();

      expect(drawn && kept(drawn)).toBe(true);
      expect(kept(outside)).toBe(true);
    });

    it('uses the last position, not the one that was measured last', async () => {
      const record = store(INSIDE);
      await render();
      const drag = press(handle(record, 1));
      drag.move([5, 9]);
      await render();
      drag.move([5, 25]);
      drag.release();

      expect(kept(record)).toBe(false);
      expect(history.undo()).toBe(true);
      expect(kept(record)).toBe(true);
    });

    it('keeps a finding that is clicked after another one was removed', async () => {
      const [moved, clicked] = [store(INSIDE), store([10, 5])];
      await render();
      const drag = press(handle(moved, 1));
      drag.move([5, 25]);
      drag.release();
      expect(kept(moved)).toBe(false);

      press(handle(clicked, 1)).release();
      expect(kept(clicked)).toBe(true);
    });

    it('removes a finding that is moved out of the image as a whole', async () => {
      const record = store(INSIDE);
      await render();
      const drag = press(onOutline[toolName]);
      drag.move([-6, 5]);
      drag.release();

      expect(kept(record)).toBe(false);
    });

    it('waits for the second click of a drawing by two clicks', () => {
      const pointer = press([13, 13]);
      pointer.release();
      expect(annotation.state.getAllAnnotations()).toHaveLength(1);

      pointer.hover([14, 20]);
      pointer.release();
      expect(annotation.state.getAllAnnotations()).toHaveLength(0);
    });

    it('keeps a finding that comes back into the image', async () => {
      const record = store(INSIDE);
      await render();
      const drag = press(handle(record, 1));
      drag.move([5, 25]);
      await render();
      drag.move([5, 9]);
      drag.release();

      expect(kept(record)).toBe(true);
    });

    it.each([
      ['inside the image', INSIDE],
      ['past the edge', OUTSIDE],
    ])('keeps a finding %s when only its text moves', async (_, center) => {
      const record = store(center);
      if (center === INSIDE) store(OUTSIDE);
      await render();
      const { textBox } = record.data.handles;
      tool.handleSelectedCallback(
        { detail: { element }, preventDefault() {} },
        record,
        textBox
      );
      tool.editData.movingTextBox = true;
      const world = [1, 1, 0];
      element.dispatchEvent(
        new CustomEvent(MOUSE_DRAG, {
          detail: { element, deltaPoints: { world } },
        })
      );
      element.dispatchEvent(new CustomEvent(MOUSE_UP, { detail: { element } }));

      expect(textBox.worldPosition).toEqual([2, 15, 0]);
      expect(kept(record)).toBe(true);
    });
  }
);

describe.each(['Height', 'EllipticalROI'])(
  '%s without preventHandleOutsideImage',
  (toolName) => {
    it('keeps a drawing past the edge', async () => {
      await open(toolName, false);
      expect(draw([13, 13], [14, 20])).toBeDefined();
    });
  }
);
