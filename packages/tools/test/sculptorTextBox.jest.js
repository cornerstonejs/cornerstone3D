import {
  addTool,
  annotation,
  context,
  PlanarFreehandROITool,
  SculptorTool,
  setReadOnly,
  utilities,
} from '../src';
import {
  Freehand,
  history,
  openContourScene,
  openSecondPane,
} from './contourScene';

let scene, second, record;
const box = { x: 0, y: 0, width: 50, height: 20 };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Draw what the library asked for, without a request of its own. */
const settle = () => wait(60);
const labels = () =>
  [scene.viewport, second]
    .filter((pane) => !pane.isDestroyed)
    .map(({ element }) => !!element.querySelector('svg text'));

beforeEach(async () => {
  scene = await openContourScene({ slices: 1, interpolation: false });
  second = await openSecondPane(scene, 113);
  window.SVGElement.prototype.getBBox = () => box;
  const { group } = scene;
  for (const tool of [PlanarFreehandROITool, SculptorTool]) addTool(tool);
  group.addTool(PlanarFreehandROITool.toolName, { calculateStats: true });
  group.addTool(SculptorTool.toolName);
  group.setToolPassive(Freehand.toolName);
  group.setToolActive(PlanarFreehandROITool.toolName, {
    bindings: [{ mouseButton: 1 }],
  });
  scene.draw(
    Array.from({ length: 60 }, (_, i) => [
      8 + 4 * Math.cos((i * Math.PI) / 30),
      8 + 4 * Math.sin((i * Math.PI) / 30),
    ])
  );
  [record] = annotation.state.getAllAnnotations();
  expect(record.data.contour.closed).toBe(true);
  group.setToolPassive(PlanarFreehandROITool.toolName);
  group.setToolActive(SculptorTool.toolName, {
    bindings: [{ mouseButton: 1 }],
  });
  await redraw();
  await wait(150);
  expect(labels()).toEqual([true, true]);
});
afterEach(() => scene.close());

async function redraw() {
  utilities.triggerAnnotationRender(
    [scene.viewport, second].filter((pane) => !pane.isDestroyed)
  );
  await settle();
}
/** Push the lower edge of the circle down, up to but without the release. */
async function push() {
  const before = JSON.stringify(record.data.contour.polyline);
  const drag = scene.press([8, 11]);
  await settle();
  expect(labels()).toEqual([true, true]);
  for (const y of [11.5, 12, 12.5]) drag.move([8, y]);
  await settle();
  expect(JSON.stringify(record.data.contour.polyline)).not.toBe(before);
  return drag;
}

describe('the text box of a contour that is sculpted', () => {
  it('is hidden in every pane from the first drag to the release', async () => {
    const drag = await push();
    expect(labels()).toEqual([false, false]);
    await redraw();
    expect(labels()).toEqual([false, false]);
    drag.release();
    await settle();
    expect(labels()).toEqual([true, true]);
  });

  it('stays where the user put it', async () => {
    const { textBox } = record.data.handles;
    Object.assign(textBox, { hasMoved: true, worldPosition: [1, 13, 0] });
    await redraw();
    const drag = await push();
    expect(labels()).toEqual([false, false]);
    drag.release();
    await settle();
    expect(labels()).toEqual([true, true]);
    expect(record.data.handles.textBox).toMatchObject({
      hasMoved: true,
      worldPosition: [1, 13, 0],
    });
  });

  it('stays hidden after the release when its style hides it', async () => {
    const { display } = annotation.get(record.annotationUID);
    display.setStyle({ textBoxVisibility: false });
    await redraw();
    expect(labels()).toEqual([false, false]);
    const drag = scene.press([8, 11]);
    drag.move([8, 12]);
    drag.release();
    await settle();
    expect(labels()).toEqual([false, false]);
  });

  it('comes back when editing is no longer allowed', async () => {
    const drag = await push();
    setReadOnly({ annotationUID: record.annotationUID }, true);
    await settle();
    expect(labels()).toEqual([true, true]);
    drag.release();
    setReadOnly({ annotationUID: record.annotationUID }, false);
  });

  it('comes back after Escape and the release', async () => {
    const drag = await push();
    context.forViewport(scene.viewport).cancel();
    drag.release();
    await settle();
    expect(labels()).toEqual([true, true]);
  });

  it('shows on a contour that is restored after its removal', async () => {
    const drag = await push();
    annotation.state.removeAnnotation(record.annotationUID, {
      recordHistory: true,
    });
    drag.release();
    expect(history.undo()).toBe(true);
    await redraw();
    expect(labels()).toEqual([true, true]);
  });

  it('comes back in the other panes when the pane of the drag closes', async () => {
    await push();
    scene.viewport.getRenderingEngine().disableElement(scene.viewport.id);
    await redraw();
    expect(labels()).toEqual([true]);
  });

  it('makes no step and leaves no mark on the annotation', async () => {
    const steps = history.cursor;
    const drag = await push();
    const during = Object.keys(record).sort();
    drag.release();
    await settle();
    expect(history.cursor).toBe(steps + 1);
    expect(Object.keys(record).sort()).toEqual(during);
  });
});
