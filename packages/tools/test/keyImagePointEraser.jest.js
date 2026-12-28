import {
  addTool,
  annotation,
  EraserTool,
  Enums,
  KeyImageTool,
  LengthTool,
  ToolGroupManager,
  utilities,
} from '../src';
import { setPointerHeld } from '../src/eventListeners/pointerState';
import { history, openBrushScene } from './brushScene';

const { MOUSE_DOWN, MOUSE_DOWN_ACTIVATE, MOUSE_DRAG, MOUSE_UP } = Enums.Events;
/** Where a key image that is not a point draws its arrow. */
const CORNER = [5, 5];
const uids = () =>
  annotation.state.getAllAnnotations().map((record) => record.annotationUID);

let scene;
let element;
let group;

beforeAll(() => [EraserTool, KeyImageTool, LengthTool].forEach(addTool));

beforeEach(async () => {
  scene = await openBrushScene();
  element = scene.viewport.element;
  group = ToolGroupManager.getToolGroup(scene.key);
  for (const { toolName } of [EraserTool, KeyImageTool, LengthTool])
    group.addTool(toolName);
  group.setToolEnabled(KeyImageTool.toolName);
  group.setToolPassive(KeyImageTool.toolName);
});

afterEach(() => {
  annotation.state.removeAllAnnotations();
  scene.close();
});

const activate = ({ toolName }) =>
  group.setToolActive(toolName, { bindings: [{ mouseButton: 1 }] });

function send(name, canvas, start = canvas) {
  const at = (point) => ({
    page: point,
    client: point,
    canvas: point,
    world: scene.viewport.canvasToWorld(point),
  });
  const event = new CustomEvent(name, {
    cancelable: true,
    detail: {
      eventName: name,
      element,
      viewportId: scene.viewport.id,
      renderingEngineId: scene.viewport.renderingEngineId,
      startPoints: at(start),
      lastPoints: at(start),
      currentPoints: at(canvas),
      deltaPoints: at(canvas.map((value, i) => value - start[i])),
      mouseButton: 1,
      event: { timeStamp: 1, preventDefault() {}, stopPropagation() {} },
    },
  });
  element.dispatchEvent(event);
  return event;
}

function drag(from, to = from) {
  setPointerHeld('mouse', true);
  if (!send(MOUSE_DOWN, from).defaultPrevented) send(MOUSE_DOWN_ACTIVATE, from);
  if (to !== from) send(MOUSE_DRAG, to, from);
  send(MOUSE_UP, to, from);
  setPointerHeld('mouse', false);
}

/** A key image that is drawn as a point at a pixel of the 16 x 16 image. */
function store([x, y]) {
  const record = {
    annotationUID: `key-image-${x}-${y}`,
    highlighted: false,
    isVisible: true,
    metadata: {
      toolName: KeyImageTool.toolName,
      ...scene.viewport.getViewReference(),
    },
    data: { isPoint: true, handles: { points: [[x, y, 0]] } },
  };
  annotation.state.addAnnotation(record, { viewport: scene.viewport });
  return record;
}
const canvasOf = ({ data }) =>
  scene.viewport.worldToCanvas(data.handles.points[0]);

describe('point key images on one slice', () => {
  let left;
  let right;

  beforeEach(async () => {
    left = store([5, 8]);
    right = store([12, 8]);
    utilities.triggerAnnotationRender([scene.viewport]);
    await scene.rendered();
  });

  it('erases only the point that is clicked, and one Undo brings it back', () => {
    activate(EraserTool);
    drag(canvasOf(left));

    expect(uids()).toEqual([right.annotationUID]);
    expect(history.undo()).toBe(true);
    expect(uids()).toHaveLength(2);
  });

  it('erases nothing with a click in the corner', () => {
    activate(EraserTool);
    drag(CORNER);

    expect(uids()).toHaveLength(2);
    expect(history.canUndo).toBe(false);
  });

  it('finds the point after a zoom', () => {
    const before = canvasOf(right);
    const { viewport } = scene;
    viewport.setZoom(viewport.getZoom() * 2);
    const after = canvasOf(right);
    expect(
      Math.hypot(after[0] - before[0], after[1] - before[1])
    ).toBeGreaterThan(10);

    activate(EraserTool);
    drag(before);
    expect(uids()).toHaveLength(2);
    drag(after);
    expect(uids()).toEqual([left.annotationUID]);
  });

  it('leaves the corner free for a new length', () => {
    activate(LengthTool);
    const canvas = scene.viewport.worldToCanvas([2, 2, 0]);
    group.setToolConfiguration(KeyImageTool.toolName, {
      canvasPosition: canvas.map((value) => value + 5),
    });
    drag(canvas, scene.viewport.worldToCanvas([8, 2, 0]));

    expect(uids()).toHaveLength(3);
    expect(left.highlighted || right.highlighted).toBe(false);
  });
});
